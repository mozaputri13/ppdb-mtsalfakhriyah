import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { db } from '../db/database.js';
import { authenticate, csrfProtection, requireRole } from '../middleware/auth.js';
import { uploadDocument } from '../middleware/upload.js';
import { createDocumentKey, putDocument, removeDocument } from '../storage/documents.js';

const router = express.Router();

const textLimits = {
  nik: 16, nama: 150, tempatLahir: 100, tanggalLahir: 10, jenisKelamin: 20,
  agama: 40, alamat: 500, namaAyah: 150, pekerjaanAyah: 100, namaIbu: 150,
  pekerjaanIbu: 100, whatsappOrtu: 25, sekolahAsal: 200, npsnAsal: 8, tahunLulus: 4
};

router.use(authenticate, csrfProtection, requireRole('student'));

async function getStudentRegistration(userId) {
  return db.prepare('SELECT * FROM registrations WHERE user_id = ?').get(userId);
}

function isVerified(value) {
  return value === true || value === 1;
}

router.get('/registration', async (req, res) => {
  try {
    const registration = await getStudentRegistration(req.user.id);
    if (!registration) return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });

    const [studentProfile, parentProfile, schoolOrigin, docs] = await Promise.all([
      db.prepare('SELECT * FROM student_profiles WHERE registration_id = ?').get(registration.id),
      db.prepare('SELECT * FROM parent_profiles WHERE registration_id = ?').get(registration.id),
      db.prepare('SELECT * FROM school_origins WHERE registration_id = ?').get(registration.id),
      db.prepare(`SELECT id, document_type, file_name, file_size, mime_type, is_verified, created_at
        FROM uploaded_documents WHERE registration_id = ?`).all(registration.id)
    ]);

    const documents = { kk: null, akta: null, pasfoto: null, skl: null };
    for (const document of docs) {
      documents[document.document_type] = {
        id: document.id,
        name: document.file_name,
        size: document.file_size > 1024 * 1024 ? `${(document.file_size / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(document.file_size / 1024)} KB`,
        uploaded: true,
        isVerified: isVerified(document.is_verified)
      };
    }

    return res.json({
      registration: {
        id: registration.id,
        nisn: req.user.nisn,
        jalur: registration.jalur,
        status: registration.status,
        revisiNotes: registration.revisi_notes,
        submittedAt: registration.submitted_at,
        studentProfile: studentProfile || {},
        parentProfile: parentProfile || {},
        schoolOrigin: schoolOrigin || {},
        documents
      }
    });
  } catch (error) {
    console.error('Get registration error:', error.message);
    return res.status(500).json({ error: 'Gagal memuat data pendaftaran.' });
  }
});

router.put('/registration', async (req, res) => {
  try {
    const registration = await getStudentRegistration(req.user.id);
    if (!registration) return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    if (!['Draft', 'Needs Revision'].includes(registration.status)) {
      return res.status(403).json({ error: `Formulir tidak dapat diubah karena status pendaftaran saat ini adalah "${registration.status}".` });
    }

    const body = req.body || {};
    const {
      jalur, nik, nama, tempatLahir, tanggalLahir, jenisKelamin, agama, alamat,
      namaAyah, pekerjaanAyah, namaIbu, pekerjaanIbu, whatsappOrtu,
      sekolahAsal, npsnAsal, tahunLulus, nilaiRataRata
    } = body;

    for (const [field, maxLength] of Object.entries(textLimits)) {
      const value = body[field];
      if (value !== undefined && (typeof value !== 'string' || value.length > maxLength)) {
        return res.status(400).json({ error: `Format atau panjang field ${field} tidak valid.` });
      }
    }
    if (nik && !/^\d{16}$/.test(nik)) return res.status(400).json({ error: 'NIK harus terdiri dari tepat 16 digit angka.' });
    if (jalur && !['Reguler', 'Prestasi', 'Afirmasi'].includes(jalur)) return res.status(400).json({ error: 'Jalur pendaftaran tidak valid.' });
    if (jenisKelamin && !['Laki-laki', 'Perempuan'].includes(jenisKelamin)) return res.status(400).json({ error: 'Jenis kelamin tidak valid.' });
    if (agama && !['Islam', 'Kristen', 'Katolik', 'Hindu', 'Buddha', 'Konghucu', 'Lainnya'].includes(agama)) return res.status(400).json({ error: 'Pilihan agama tidak valid.' });
    if (tanggalLahir) {
      const date = new Date(`${tanggalLahir}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalLahir) || Number.isNaN(date.getTime())
        || date.toISOString().slice(0, 10) !== tanggalLahir || date > new Date()) {
        return res.status(400).json({ error: 'Tanggal lahir tidak valid atau berada di masa depan.' });
      }
    }
    if (npsnAsal && !/^\d{8}$/.test(npsnAsal)) return res.status(400).json({ error: 'NPSN harus terdiri dari 8 digit angka.' });
    if (tahunLulus && !/^\d{4}$/.test(tahunLulus)) return res.status(400).json({ error: 'Tahun lulus harus terdiri dari 4 digit.' });
    if (whatsappOrtu && !/^\+?[\d\s().-]{8,25}$/.test(whatsappOrtu)) return res.status(400).json({ error: 'Nomor WhatsApp tidak valid.' });
    if (nilaiRataRata !== undefined && nilaiRataRata !== '') {
      const score = Number(nilaiRataRata);
      if (!Number.isFinite(score) || score < 0 || score > 100) return res.status(400).json({ error: 'Nilai rata-rata harus berada di antara 0 dan 100.' });
    }

    await db.transaction(async (tx) => {
      const current = await tx.prepare('SELECT status FROM registrations WHERE id = ? AND user_id = ?').get(registration.id, req.user.id);
      if (!current || !['Draft', 'Needs Revision'].includes(current.status)) {
        const error = new Error('Status pendaftaran berubah. Muat ulang dan periksa status terbaru.');
        error.statusCode = 409;
        throw error;
      }
      if (jalur) await tx.prepare('UPDATE registrations SET jalur = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(jalur, registration.id);

      await tx.prepare(`
        INSERT INTO student_profiles (id, registration_id, nik, nama_lengkap, tempat_lahir, tanggal_lahir, jenis_kelamin, agama, alamat_lengkap)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (registration_id) DO UPDATE SET
          nik = excluded.nik, nama_lengkap = excluded.nama_lengkap, tempat_lahir = excluded.tempat_lahir,
          tanggal_lahir = excluded.tanggal_lahir, jenis_kelamin = excluded.jenis_kelamin,
          agama = excluded.agama, alamat_lengkap = excluded.alamat_lengkap
      `).run(crypto.randomUUID(), registration.id, nik || '', nama || req.user.nama, tempatLahir || '', tanggalLahir || null, jenisKelamin || null, agama || null, alamat || '');

      await tx.prepare(`
        INSERT INTO parent_profiles (id, registration_id, nama_ayah, pekerjaan_ayah, nama_ibu, pekerjaan_ibu, no_whatsapp)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (registration_id) DO UPDATE SET
          nama_ayah = excluded.nama_ayah, pekerjaan_ayah = excluded.pekerjaan_ayah,
          nama_ibu = excluded.nama_ibu, pekerjaan_ibu = excluded.pekerjaan_ibu, no_whatsapp = excluded.no_whatsapp
      `).run(crypto.randomUUID(), registration.id, namaAyah || '', pekerjaanAyah || '', namaIbu || '', pekerjaanIbu || '', whatsappOrtu || '');

      await tx.prepare(`
        INSERT INTO school_origins (id, registration_id, nama_sekolah, npsn, tahun_lulus, nilai_rata_rata)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (registration_id) DO UPDATE SET
          nama_sekolah = excluded.nama_sekolah, npsn = excluded.npsn,
          tahun_lulus = excluded.tahun_lulus, nilai_rata_rata = excluded.nilai_rata_rata
      `).run(crypto.randomUUID(), registration.id, sekolahAsal || '', npsnAsal || '', tahunLulus || '', nilaiRataRata === undefined || nilaiRataRata === '' ? 0 : Number(nilaiRataRata));

      await tx.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'UPDATE_REGISTRATION_DRAFT', ?, 'Siswa memperbarui draf pendaftaran', ?)
      `).run(req.user.id, registration.id, req.ip || null);
    });
    return res.json({ message: 'Formulir berhasil disimpan.' });
  } catch (error) {
    console.error('Update registration error:', error.message);
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Gagal memperbarui formulir pendaftaran.' });
  }
});

router.post('/submit', async (req, res) => {
  try {
    const registration = await getStudentRegistration(req.user.id);
    if (!registration) return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    if (!['Draft', 'Needs Revision'].includes(registration.status)) {
      return res.status(400).json({ error: `Pendaftaran sudah dikirim sebelumnya (status saat ini: ${registration.status}).` });
    }

    const countResult = await db.prepare(`
      SELECT COUNT(DISTINCT document_type) AS count FROM uploaded_documents WHERE registration_id = ?
    `).get(registration.id);
    const documentCount = Number(countResult?.count || 0);
    if (documentCount < 4) return res.status(400).json({ error: `Seluruh 4 berkas wajib diunggah (saat ini: ${documentCount} dari 4).` });

    const profile = await db.prepare(`
      SELECT sp.nik, sp.nama_lengkap, sp.tempat_lahir, sp.tanggal_lahir, sp.jenis_kelamin, sp.agama, sp.alamat_lengkap,
             pp.nama_ayah, pp.pekerjaan_ayah, pp.nama_ibu, pp.pekerjaan_ibu, pp.no_whatsapp,
             so.nama_sekolah, so.tahun_lulus, so.nilai_rata_rata
      FROM registrations r
      LEFT JOIN student_profiles sp ON sp.registration_id = r.id
      LEFT JOIN parent_profiles pp ON pp.registration_id = r.id
      LEFT JOIN school_origins so ON so.registration_id = r.id
      WHERE r.id = ? AND r.user_id = ?
    `).get(registration.id, req.user.id);
    const score = Number(profile?.nilai_rata_rata);
    if (!profile || !/^\d{16}$/.test(profile.nik || '') || !profile.nama_lengkap || !profile.tempat_lahir
      || !profile.tanggal_lahir || !profile.jenis_kelamin || !profile.agama || !profile.alamat_lengkap
      || !profile.nama_ayah || !profile.pekerjaan_ayah || !profile.nama_ibu || !profile.pekerjaan_ibu
      || !/^\+?[\d\s().-]{8,25}$/.test(profile.no_whatsapp || '') || !profile.nama_sekolah || !profile.tahun_lulus
      || !Number.isFinite(score) || score < 0 || score > 100) {
      return res.status(400).json({ error: 'Lengkapi biodata, data orang tua, sekolah asal, dan nilai dengan benar sebelum mengirim.' });
    }

    await db.transaction(async (tx) => {
      const result = await tx.prepare(`
        UPDATE registrations SET status = 'Submitted', submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND user_id = ? AND status IN ('Draft', 'Needs Revision')
      `).run(registration.id, req.user.id);
      if (result.changes !== 1) {
        const error = new Error('Status pendaftaran berubah. Muat ulang halaman dan periksa status terbaru.');
        error.statusCode = 409;
        throw error;
      }
      await tx.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'SUBMIT_REGISTRATION', ?, 'Pendaftaran berhasil dikirim oleh siswa', ?)
      `).run(req.user.id, registration.id, req.ip || null);
    });

    return res.json({ message: 'Pendaftaran berhasil dikirim ke Panitia PPDB.', status: 'Submitted' });
  } catch (error) {
    console.error('Submit registration error:', error.message);
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Gagal mengirim pendaftaran.' });
  }
});

router.post('/upload', uploadDocument.single('file'), async (req, res) => {
  let newStorageKey = null;
  try {
    const registration = await getStudentRegistration(req.user.id);
    if (!registration) return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    if (!['Draft', 'Needs Revision'].includes(registration.status)) return res.status(403).json({ error: 'Unggah berkas tidak diizinkan pada status saat ini.' });
    const documentType = req.body?.documentType;
    if (!['kk', 'akta', 'pasfoto', 'skl'].includes(documentType)) return res.status(400).json({ error: 'Tipe dokumen tidak valid.' });
    if (!req.file?.buffer) return res.status(400).json({ error: 'Berkas tidak ditemukan dalam permintaan.' });

    const extension = path.extname(req.file.originalname).toLowerCase();
    const header = req.file.buffer.subarray(0, 8);
    const validPdf = extension === '.pdf' && req.file.mimetype === 'application/pdf' && header.subarray(0, 5).toString() === '%PDF-';
    const validJpeg = ['.jpg', '.jpeg'].includes(extension) && ['image/jpeg', 'image/jpg'].includes(req.file.mimetype)
      && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    const validPng = extension === '.png' && req.file.mimetype === 'image/png'
      && header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!validPdf && !validJpeg && !validPng) {
      return res.status(400).json({ error: 'Isi berkas tidak cocok dengan format PDF, JPG, atau PNG yang diizinkan.' });
    }

    const mimeType = validJpeg ? 'image/jpeg' : req.file.mimetype;
    const oldDocument = await db.prepare(`
      SELECT id, file_path FROM uploaded_documents WHERE registration_id = ? AND document_type = ?
    `).get(registration.id, documentType);
    newStorageKey = createDocumentKey(registration.id, extension);
    await putDocument(newStorageKey, req.file.buffer, mimeType);
    const documentId = crypto.randomUUID();

    await db.transaction(async (tx) => {
      const current = await tx.prepare('SELECT status FROM registrations WHERE id = ? AND user_id = ?').get(registration.id, req.user.id);
      if (!current || !['Draft', 'Needs Revision'].includes(current.status)) {
        const error = new Error('Status pendaftaran berubah sehingga dokumen tidak dapat diganti.');
        error.statusCode = 409;
        throw error;
      }
      await tx.prepare('DELETE FROM uploaded_documents WHERE registration_id = ? AND document_type = ?').run(registration.id, documentType);
      await tx.prepare(`
        INSERT INTO uploaded_documents (id, registration_id, document_type, file_path, file_name, file_size, mime_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(documentId, registration.id, documentType, newStorageKey, path.basename(req.file.originalname).slice(0, 255), req.file.size, mimeType);
      await tx.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'UPLOAD_REGISTRATION_DOCUMENT', ?, ?, ?)
      `).run(req.user.id, registration.id, `Dokumen ${documentType} diunggah`, req.ip || null);
    });

    if (oldDocument?.file_path) {
      try { await removeDocument(oldDocument.file_path); }
      catch (error) { console.error('Failed to remove replaced document:', error.message); }
    }
    newStorageKey = null;
    return res.json({
      message: `Berkas ${documentType.toUpperCase()} berhasil diunggah.`,
      document: { id: documentId, documentType, fileName: path.basename(req.file.originalname), fileSize: req.file.size }
    });
  } catch (error) {
    if (newStorageKey) {
      try { await removeDocument(newStorageKey); } catch (cleanupError) { console.error('Failed to clean orphan document:', cleanupError.message); }
    }
    console.error('Upload document error:', error.message);
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Gagal mengunggah berkas.' });
  }
});

export default router;
