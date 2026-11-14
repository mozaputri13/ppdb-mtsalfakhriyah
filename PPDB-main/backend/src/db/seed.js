import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { db, initDatabase } from './database.js';

export async function seedInitialData() {
  if (process.env.NODE_ENV === 'production') throw new Error('Seeder lokal tidak boleh dijalankan di production.');
  await initDatabase();
  const existing = await db.prepare('SELECT id FROM users LIMIT 1').get();
  if (existing) return;
  const demoPassword = process.env.PPDB_DEMO_PASSWORD;
  if (typeof demoPassword !== 'string' || demoPassword.length < 12 || Buffer.byteLength(demoPassword, 'utf8') > 72) {
    console.log('Seeder lokal dilewati. Set PPDB_DEMO_PASSWORD minimal 12 karakter untuk membuat akun demo.');
    return;
  }

  const id = crypto.randomUUID();
  const registrationId = `LOCAL-${crypto.randomUUID()}`;
  const passwordHash = await bcrypt.hash(demoPassword, 12);
  await db.transaction(async (tx) => {
    await tx.prepare(`
      INSERT INTO users (id, nisn, email, nama, password_hash, role)
      VALUES (?, ?, ?, ?, ?, 'student')
    `).run(id, '0098765432', 'siswa.demo@lokal.invalid', 'Calon Siswa Demo', passwordHash);
    await tx.prepare(`
      INSERT INTO registrations (id, user_id, jalur, status)
      VALUES (?, ?, 'Reguler', 'Draft')
    `).run(registrationId, id);
    await tx.prepare(`
      INSERT INTO student_profiles (id, registration_id, nik, nama_lengkap)
      VALUES (?, ?, '', 'Calon Siswa Demo')
    `).run(crypto.randomUUID(), registrationId);
  });
  console.log('Akun demo lokal dibuat: NISN 0098765432. Gunakan nilai PPDB_DEMO_PASSWORD yang sudah disetel.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seedInitialData().catch((err) => {
    console.error('Gagal menjalankan seeder:', err.message);
    process.exitCode = 1;
  });
}
