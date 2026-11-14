import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db/database.js';

const configuredJwtSecret = process.env.JWT_SECRET;
if (process.env.NODE_ENV === 'production' && (!configuredJwtSecret || Buffer.byteLength(configuredJwtSecret) < 32)) {
  throw new Error('JWT_SECRET wajib diisi dengan rahasia acak minimal 32 byte di production.');
}
export const JWT_SECRET = configuredJwtSecret || 'ppdb-local-development-secret-only';

const COOKIE_SECURE = process.env.NODE_ENV === 'production';
const SESSION_COOKIE = 'ppdb_session';
const CSRF_COOKIE = 'ppdb_csrf';
const ADMIN_IDLE_MS = 30 * 60 * 1000;
const STUDENT_SESSION_MS = 12 * 60 * 60 * 1000;
const ADMIN_ABSOLUTE_MS = 8 * 60 * 60 * 1000;

function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try { cookies[name] = decodeURIComponent(value); } catch { cookies[name] = ''; }
  }
  return cookies;
}

function cookieOptions(maxAgeSeconds, httpOnly) {
  return [
    `${httpOnly ? SESSION_COOKIE : CSRF_COOKIE}=`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'SameSite=Strict',
    ...(httpOnly ? ['HttpOnly'] : []),
    ...(COOKIE_SECURE ? ['Secure'] : [])
  ].join('; ');
}

export function setSessionCookies(res, token, csrfToken, maxAgeMs) {
  const maxAgeSeconds = Math.ceil(maxAgeMs / 1000);
  res.append('Set-Cookie', [
    cookieOptions(maxAgeSeconds, true).replace(`${SESSION_COOKIE}=`, `${SESSION_COOKIE}=${encodeURIComponent(token)}`),
    cookieOptions(maxAgeSeconds, false).replace(`${CSRF_COOKIE}=`, `${CSRF_COOKIE}=${encodeURIComponent(csrfToken)}`)
  ]);
}

export function clearSessionCookies(res) {
  res.append('Set-Cookie', [cookieOptions(0, true), cookieOptions(0, false)]);
}

export function createSessionToken(session, user) {
  const maxAgeSeconds = user.role === 'admin' ? Math.floor(ADMIN_ABSOLUTE_MS / 1000) : Math.floor(STUDENT_SESSION_MS / 1000);
  return jwt.sign({ id: user.id, role: user.role, sid: session.id }, JWT_SECRET, {
    expiresIn: maxAgeSeconds,
    issuer: 'ppdb-api',
    audience: 'ppdb-web'
  });
}

export function getSessionDurations(role) {
  const now = Date.now();
  const absoluteMs = role === 'admin' ? ADMIN_ABSOLUTE_MS : STUDENT_SESSION_MS;
  const idleMs = role === 'admin' ? ADMIN_IDLE_MS : STUDENT_SESSION_MS;
  return {
    idleExpiresAt: new Date(now + idleMs).toISOString(),
    absoluteExpiresAt: new Date(now + absoluteMs).toISOString(),
    cookieMaxAgeMs: idleMs
  };
}

export function hashCsrfToken(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export async function authenticate(req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: 'Sesi tidak ditemukan. Silakan masuk kembali.' });

  try {
    const decoded = jwt.verify(token, JWT_SECRET, { issuer: 'ppdb-api', audience: 'ppdb-web' });
    if (!decoded.sid) return res.status(401).json({ error: 'Sesi lama tidak berlaku. Silakan masuk kembali.' });
    const session = await db.prepare(`
      SELECT s.id, s.user_id, s.csrf_hash, s.role, s.created_at, s.last_activity_at,
             s.idle_expires_at, s.absolute_expires_at, s.revoked_at,
             u.nisn, u.email, u.nama, u.role AS user_role, u.is_active
      FROM app_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.user_id = ?
    `).get(decoded.sid, decoded.id);

    const active = session && !session.revoked_at
      && (session.is_active === true || session.is_active === 1)
      && new Date(session.idle_expires_at).getTime() > Date.now()
      && new Date(session.absolute_expires_at).getTime() > Date.now()
      && session.role === decoded.role && session.user_role === decoded.role;
    if (!active) {
      clearSessionCookies(res);
      return res.status(401).json({ error: 'Sesi berakhir atau akun tidak aktif. Silakan masuk kembali.' });
    }

    req.user = { id: session.user_id, nisn: session.nisn, email: session.email, nama: session.nama, role: session.user_role };
    req.session = { id: session.id, csrfHash: session.csrf_hash, role: session.role };

    const durations = getSessionDurations(session.role);
    const boundedIdleExpiry = Math.min(Date.now() + durations.cookieMaxAgeMs, new Date(session.absolute_expires_at).getTime());
    await db.prepare(`
      UPDATE app_sessions SET last_activity_at = CURRENT_TIMESTAMP, idle_expires_at = ?
      WHERE id = ? AND revoked_at IS NULL
    `).run(new Date(boundedIdleExpiry).toISOString(), session.id);
    setSessionCookies(res, token, cookies[CSRF_COOKIE] || '', boundedIdleExpiry - Date.now());
    next();
  } catch (error) {
    console.error('Session validation error:', error.message);
    clearSessionCookies(res);
    return res.status(401).json({ error: 'Sesi telah kedaluwarsa atau tidak valid. Silakan masuk kembali.' });
  }
}

export function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

  const origin = req.get('origin');
  if (origin) {
    const sameOrigin = `${req.protocol}://${req.get('host')}`;
    const configuredOrigins = [
      ...(process.env.CORS_ORIGIN || '').split(','),
      ...(process.env.PUBLIC_APP_URL || '').split(','),
      sameOrigin
    ].map((value) => value.trim()).filter(Boolean);
    const developmentOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:3000', 'http://127.0.0.1:3000'];
    const allowed = process.env.NODE_ENV === 'production' ? configuredOrigins : developmentOrigins;
    if (!allowed.includes(origin)) return res.status(403).json({ error: 'Asal permintaan tidak diizinkan.' });
  }

  if (!req.session) return next();
  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE] || '';
  const headerToken = req.get('x-csrf-token') || '';
  if (!cookieToken || !headerToken || cookieToken !== headerToken) {
    return res.status(403).json({ error: 'Token keamanan formulir tidak valid. Muat ulang halaman dan coba kembali.' });
  }
  const suppliedHash = hashCsrfToken(headerToken);
  const expected = Buffer.from(req.session.csrfHash || '');
  const supplied = Buffer.from(suppliedHash);
  if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
    return res.status(403).json({ error: 'Token keamanan formulir tidak valid. Muat ulang halaman dan coba kembali.' });
  }
  next();
}

export function requireRole(allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Autentikasi diperlukan.' });
    const roles = Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles];
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Akses ditolak untuk peran akun ini.' });
    }
    next();
  };
}
