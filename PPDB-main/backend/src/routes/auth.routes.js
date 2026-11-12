import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import { db } from '../db/database.js';
import { authenticate, JWT_SECRET } from '../middleware/auth.js';
import { rateLimiter } from '../middleware/rateLimiter.js';

const router = express.Router();

const authLimiter = rateLimiter({
  maxAttempts: 15,
  windowMs: 15 * 60 * 1000,
  message: 'Terlalu banyak percobaan autentikasi. Demi keamanan, akun Anda dibatasi sementara. Coba lagi dalam 15 menit.'
});

// POST /api/auth/register (Registrasi Akun Siswa Baru)
router.post('/register', authLimiter, async (req, res) => {
  try {
    const { nisn, nama, password } = req.body;
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const normalizedNisn = typeof nisn === 'string' ? nisn.trim() : '';
    const normalizedNama = typeof nama === 'string' ? nama.trim() : '';

    if (!/^\d{10}$/.test(normalizedNisn)) {
      return res.status(400).json({ error: 'NISN wajib terdiri dari 10 digit angka resmi.' });
    }
    if (!normalizedNama || normalizedNama.length > 150 || !email || email.length > 254 || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Semua field wajib diisi lengkap.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Alamat email tidak valid.' });
    }
    if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
      return res.status(400).json({ error: 'Kata sandi harus minimal 12 karakter dan maksimal 72 byte UTF-8.' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE nisn = ? OR lower(email) = ?').get(normalizedNisn, email);
    if (existing) {
      return res.status(409).json({ error: 'NISN atau Email sudah terdaftar. Silakan masuk menggunakan akun tersebut.' });
    }

    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(password, salt);
    const userId = crypto.randomUUID();

    const regId = `PPDB-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO users (id, nisn, email, nama, password_hash, role)
        VALUES (?, ?, ?, ?, ?, 'student')
      `).run(userId, normalizedNisn, email, normalizedNama, passwordHash);
      db.prepare(`
        INSERT INTO registrations (id, user_id, jalur, status)
        VALUES (?, ?, 'Reguler', 'Draft')
      `).run(regId, userId);
      db.prepare(`
        INSERT INTO student_profiles (id, registration_id, nik, nama_lengkap)
        VALUES (?, ?, '', ?)
      `).run(crypto.randomUUID(), regId, normalizedNama);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      if (err.code?.includes('CONSTRAINT') || /UNIQUE constraint failed/i.test(err.message)) {
        return res.status(409).json({ error: 'NISN atau email sudah terdaftar. Silakan masuk menggunakan akun tersebut.' });
      }
      throw err;
    }

    // Sign JWT
    const token = jwt.sign({ id: userId, role: 'student' }, JWT_SECRET, { expiresIn: '12h', issuer: 'ppdb-api', audience: 'ppdb-web' });

    res.status(201).json({
      message: 'Registrasi berhasil.',
      token,
      user: {
        id: userId,
        nisn: normalizedNisn,
        email,
        nama: normalizedNama,
        role: 'student',
        registrationId: regId
      }
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Terjadi kesalahan pada server saat registrasi.' });
  }
});

// POST /api/auth/login (Login Siswa atau Panitia)
router.post('/login', authLimiter, async (req, res) => {
  try {
    const { identifier, password } = req.body; // identifier can be email or nisn

    if (typeof identifier !== 'string' || identifier.length > 254 || typeof password !== 'string' || password.length > 200 || !identifier || !password) {
      return res.status(400).json({ error: 'Email/NISN dan kata sandi wajib diisi.' });
    }

    const user = db.prepare('SELECT * FROM users WHERE lower(email) = lower(?) OR nisn = ?').get(identifier.trim(), identifier.trim());
    if (!user || user.is_active !== 1) {
      return res.status(401).json({ error: 'Email, NISN, atau kata sandi tidak sesuai.' });
    }

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Email, NISN, atau kata sandi tidak sesuai.' });
    }

    let registrationId = null;
    if (user.role === 'student') {
      const reg = db.prepare('SELECT id FROM registrations WHERE user_id = ?').get(user.id);
      if (reg) registrationId = reg.id;
    }

    const token = jwt.sign({ id: user.id, role: user.role }, JWT_SECRET, { expiresIn: '12h', issuer: 'ppdb-api', audience: 'ppdb-web' });

    res.json({
      message: 'Login berhasil.',
      token,
      user: {
        id: user.id,
        nisn: user.nisn,
        email: user.email,
        nama: user.nama,
        role: user.role,
        registrationId
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Terjadi kesalahan pada server saat proses login.' });
  }
});

// GET /api/auth/me
router.get('/me', authenticate, (req, res) => {
  let registrationId = null;
  if (req.user.role === 'student') {
    const reg = db.prepare('SELECT id FROM registrations WHERE user_id = ?').get(req.user.id);
    if (reg) registrationId = reg.id;
  }

  res.json({
    user: {
      id: req.user.id,
      nisn: req.user.nisn,
      email: req.user.email,
      nama: req.user.nama,
      role: req.user.role,
      registrationId
    }
  });
});

export default router;
