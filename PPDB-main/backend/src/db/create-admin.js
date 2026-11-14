import 'dotenv/config';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db, initDatabase, closeDatabase, usingPostgres } from './database.js';
import { createOtpAuthUri, encryptTotpSecret, generateTotpSecret } from '../security/totp.js';

const email = process.env.PPDB_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.PPDB_ADMIN_PASSWORD;
const name = process.env.PPDB_ADMIN_NAME?.trim() || 'Panitia PPDB';

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
  console.error('Set PPDB_ADMIN_EMAIL dan PPDB_ADMIN_PASSWORD (minimal 12 karakter, maksimal 72 byte UTF-8) melalui environment/secret manager.');
  process.exit(1);
}

try {
  await initDatabase();
  const existing = await db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
  if (existing) throw new Error('Email tersebut sudah digunakan. Tidak ada akun yang diubah.');

  const totpSecret = generateTotpSecret();
  const id = crypto.randomUUID();
  const passwordHash = await bcrypt.hash(password, 12);
  await db.prepare(`
    INSERT INTO users (id, email, nama, password_hash, role, mfa_secret_ciphertext, mfa_enabled)
    VALUES (?, ?, ?, ?, 'admin', ?, ?)
  `).run(id, email, name, passwordHash, encryptTotpSecret(totpSecret), usingPostgres ? true : 1);

  console.log('Akun admin berhasil dibuat dengan MFA aktif.');
  console.log('Tambahkan URI berikut ke aplikasi autentikator panitia (ditampilkan sekali):');
  console.log(createOtpAuthUri(email, totpSecret));
  console.log('Simpan URI dengan aman. Hapus PPDB_ADMIN_PASSWORD dari environment setelah selesai.');
} catch (error) {
  console.error(`Gagal membuat akun admin: ${error.message}`);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
