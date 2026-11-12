import 'dotenv/config';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { db, initDatabase } from './database.js';

const email = process.env.PPDB_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.PPDB_ADMIN_PASSWORD;

if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password || password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) {
  console.error('Set PPDB_ADMIN_EMAIL dan PPDB_ADMIN_PASSWORD (minimal 12 karakter, maksimal 72 byte UTF-8) melalui environment/secret manager sebelum menjalankan perintah ini.');
  process.exit(1);
}

initDatabase();

if (db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email)) {
  console.error('Email tersebut sudah digunakan. Tidak ada akun yang diubah.');
  process.exit(1);
}

const passwordHash = await bcrypt.hash(password, 12);
db.prepare(`
  INSERT INTO users (id, email, nama, password_hash, role)
  VALUES (?, ?, ?, ?, 'admin')
`).run(crypto.randomUUID(), email, 'Panitia PPDB', passwordHash);

console.log('Akun admin berhasil dibuat. Hapus secret dari environment setelah selesai.');
db.close();
