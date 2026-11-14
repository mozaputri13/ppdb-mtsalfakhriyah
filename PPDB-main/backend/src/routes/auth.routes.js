import express from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db } from '../db/database.js';
import { authenticate, createSessionToken, csrfProtection, getSessionDurations, hashCsrfToken, setSessionCookies, clearSessionCookies } from '../middleware/auth.js';
import { rateLimiter } from '../middleware/rateLimiter.js';
import { decryptTotpSecret, verifyTotp } from '../security/totp.js';

const router = express.Router();
const authLimiter = rateLimiter({
  maxAttempts: 15,
  identityMaxAttempts: 8,
  windowMs: 15 * 60 * 1000,
  message: 'Terlalu banyak percobaan masuk. Tunggu 15 menit sebelum mencoba lagi.'
});

const credentialsMessage = 'Data masuk tidak cocok atau akun tidak aktif.';

function isActive(user) {
  return user?.is_active === true || user?.is_active === 1;
}

async function recordLogin(user, req, res) {
  const now = Date.now();
  const sessionId = crypto.randomUUID();
  const csrfToken = crypto.randomBytes(32).toString('base64url');
  const durations = getSessionDurations(user.role);
  const token = createSessionToken({ id: sessionId }, user);

  await db.transaction(async (tx) => {
    await tx.prepare(`
      INSERT INTO app_sessions (id, user_id, csrf_hash, role, created_at, last_activity_at, idle_expires_at, absolute_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      sessionId,
      user.id,
      hashCsrfToken(csrfToken),
      user.role,
      new Date(now).toISOString(),
      new Date(now).toISOString(),
      durations.idleExpiresAt,
      durations.absoluteExpiresAt
    );
    await tx.prepare(`
      INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
      VALUES (?, 'LOGIN_SUCCESS', ?, ?, ?)
    `).run(user.id, sessionId, `Akun ${user.role} berhasil masuk`, req.ip || null);
  });

  setSessionCookies(res, token, csrfToken, durations.cookieMaxAgeMs);
  let registrationId = null;
  if (user.role === 'student') {
    const registration = await db.prepare('SELECT id FROM registrations WHERE user_id = ?').get(user.id);
    registrationId = registration?.id || null;
  }

  return {
    user: {
      id: user.id,
      nisn: user.nisn,
      email: user.email,
      nama: user.nama,
      role: user.role,
      registrationId
    }
  };
}

router.post('/register', csrfProtection, authLimiter, async (req, res) => {
  try {
    const nisn = typeof req.body?.nisn === 'string' ? req.body.nisn.trim() : '';
    const nama = typeof req.body?.nama === 'string' ? req.body.nama.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;

    if (!/^\d{10}$/.test(nisn)) return res.status(400).json({ error: 'NISN wajib terdiri dari 10 digit angka.' });
    if (!nama || nama.length > 150 || !email || email.length > 254 || typeof password !== 'string') {
      return res.status(400).json({ error: 'Semua data pendaftaran wajib diisi.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Alamat email tidak valid.' });
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(400).json({ error: 'Kata sandi minimal 12 karakter dan maksimal 72 byte UTF-8.' });
    }

    const existing = await db.prepare('SELECT id FROM users WHERE nisn = ? OR lower(email) = ?').get(nisn, email);
    if (existing) return res.status(409).json({ error: 'NISN atau email sudah terdaftar.' });

    const user = {
      id: crypto.randomUUID(), nisn, email, nama,
      password_hash: await bcrypt.hash(password, 12),
      role: 'student'
    };
    const registrationId = `PPDB-${new Date().getFullYear()}-${crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;

    await db.transaction(async (tx) => {
      await tx.prepare(`
        INSERT INTO users (id, nisn, email, nama, password_hash, role)
        VALUES (?, ?, ?, ?, ?, 'student')
      `).run(user.id, nisn, email, nama, user.password_hash);
      await tx.prepare(`
        INSERT INTO registrations (id, user_id, jalur, status)
        VALUES (?, ?, 'Reguler', 'Draft')
      `).run(registrationId, user.id);
      await tx.prepare(`
        INSERT INTO student_profiles (id, registration_id, nik, nama_lengkap)
        VALUES (?, ?, '', ?)
      `).run(crypto.randomUUID(), registrationId, nama);
      await tx.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'STUDENT_ACCOUNT_CREATED', ?, 'Akun siswa dibuat', ?)
      `).run(user.id, registrationId, req.ip || null);
    });

    const response = await recordLogin(user, req, res);
    return res.status(201).json({ message: 'Akun siswa berhasil dibuat.', ...response });
  } catch (error) {
    if (error.code === '23505' || /UNIQUE constraint failed/i.test(error.message)) {
      return res.status(409).json({ error: 'NISN atau email sudah terdaftar.' });
    }
    console.error('Student registration error:', error.message);
    return res.status(500).json({ error: 'Pendaftaran akun belum dapat diproses.' });
  }
});

router.post('/student/login', csrfProtection, authLimiter, async (req, res) => {
  try {
    const nisn = typeof req.body?.nisn === 'string' ? req.body.nisn.trim() : '';
    const password = req.body?.password;
    if (!/^\d{10}$/.test(nisn) || typeof password !== 'string' || password.length > 200 || !password) {
      return res.status(400).json({ error: 'Masukkan NISN 10 digit dan kata sandi.' });
    }

    const user = await db.prepare("SELECT * FROM users WHERE nisn = ? AND role = 'student'").get(nisn);
    if (!isActive(user) || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: credentialsMessage });
    }

    return res.json({ message: 'Berhasil masuk.', ...(await recordLogin(user, req, res)) });
  } catch (error) {
    console.error('Student login error:', error.message);
    return res.status(500).json({ error: 'Layanan masuk belum dapat memproses permintaan.' });
  }
});

router.post('/admin/login', csrfProtection, authLimiter, async (req, res) => {
  try {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = req.body?.password;
    const otp = req.body?.otp;
    if (!email || email.length > 254 || typeof password !== 'string' || password.length > 200 || !password || typeof otp !== 'string') {
      return res.status(400).json({ error: 'Email, kata sandi, dan kode autentikator wajib diisi.' });
    }

    const user = await db.prepare("SELECT * FROM users WHERE lower(email) = ? AND role = 'admin'").get(email);
    if (!isActive(user) || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: credentialsMessage });
    }
    if (!(user.mfa_enabled === true || user.mfa_enabled === 1) || !user.mfa_secret_ciphertext) {
      return res.status(403).json({ error: 'MFA admin belum disiapkan. Hubungi pengelola sistem.' });
    }

    let counter = null;
    try { counter = verifyTotp(decryptTotpSecret(user.mfa_secret_ciphertext), otp); } catch (error) {
      console.error('Admin MFA validation error:', error.message);
    }
    if (counter === null) return res.status(401).json({ error: credentialsMessage });

    const update = await db.prepare(`
      UPDATE users SET last_totp_counter = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND (last_totp_counter IS NULL OR last_totp_counter < ?)
    `).run(counter, user.id, counter);
    if (update.changes !== 1) return res.status(401).json({ error: 'Kode autentikator sudah digunakan. Tunggu kode berikutnya.' });

    return res.json({ message: 'Berhasil masuk ke panel panitia.', ...(await recordLogin(user, req, res)) });
  } catch (error) {
    console.error('Admin login error:', error.message);
    return res.status(500).json({ error: 'Layanan masuk belum dapat memproses permintaan.' });
  }
});

router.get('/me', authenticate, async (req, res) => {
  try {
    let registrationId = null;
    if (req.user.role === 'student') {
      const registration = await db.prepare('SELECT id FROM registrations WHERE user_id = ?').get(req.user.id);
      registrationId = registration?.id || null;
    }
    return res.json({ user: { ...req.user, registrationId } });
  } catch (error) {
    console.error('Session lookup error:', error.message);
    return res.status(500).json({ error: 'Gagal memuat sesi akun.' });
  }
});

router.post('/logout', authenticate, csrfProtection, async (req, res) => {
  try {
    await db.prepare('UPDATE app_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND revoked_at IS NULL').run(req.session.id);
    await db.prepare(`
      INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
      VALUES (?, 'LOGOUT', ?, 'Pengguna keluar dari sistem', ?)
    `).run(req.user.id, req.session.id, req.ip || null);
    clearSessionCookies(res);
    return res.json({ message: 'Anda telah keluar dari sistem.' });
  } catch (error) {
    console.error('Logout error:', error.message);
    clearSessionCookies(res);
    return res.status(500).json({ error: 'Sesi lokal dihapus, tetapi pembatalan sesi belum tersimpan.' });
  }
});

export default router;
