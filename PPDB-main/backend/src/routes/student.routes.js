import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '../db/database.js';
import { authenticate, requireRole } from '../middleware/auth.js';
import { uploadDocument } from '../middleware/upload.js';

const router = express.Router();

const textLimits = {
  nik: 16, nama: 150, tempatLahir: 100, tanggalLahir: 10, jenisKelamin: 20,
  agama: 40, alamat: 500, namaAyah: 150, pekerjaanAyah: 100, namaIbu: 150,
  pekerjaanIbu: 100, whatsappOrtu: 25, sekolahAsal: 200, npsnAsal: 8, tahunLulus: 4
};

router.use(authenticate);
router.use(requireRole('student'));

// Helper to get active registration for student
function getStudentRegistration(userId) {
  return db.prepare('SELECT * FROM registrations WHERE user_id = ?').get(userId);
}

// GET /api/student/registration
router.get('/registration', (req, res) => {
  try {
    const reg = getStudentRegistration(req.user.id);
    if (!reg) {
      return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    }

    const studentProfile = db.prepare('SELECT * FROM student_profiles WHERE registration_id = ?').get(reg.id) || {};
    const parentProfile = db.prepare('SELECT * FROM parent_profiles WHERE registration_id = ?').get(reg.id) || {};
    const schoolOrigin = db.prepare('SELECT * FROM school_origins WHERE registration_id = ?').get(reg.id) || {};
    const docs = db.prepare('SELECT id, document_type, file_name, file_size, mime_type, is_verified, created_at FROM uploaded_documents WHERE registration_id = ?').all(reg.id);

    // Group documents by type
    const docMap = {
      kk: null,
      akta: null,
      pasfoto: null,
      skl: null
    };

    for (const d of docs) {
      docMap[d.document_type] = {
        id: d.id,
        name: d.file_name,
        size: d.file_size > 1024 * 1024 ? `${(d.file_size / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(d.file_size / 1024)} KB`,
        uploaded: true,
        isVerified: d.is_verified === 1
      };
    }

    res.json({
      registration: {
        id: reg.id,
        nisn: req.user.nisn,
        jalur: reg.jalur,
        status: reg.status,
        revisiNotes: reg.revisi_notes,
        submittedAt: reg.submitted_at,
        studentProfile,
        parentProfile,
        schoolOrigin,
        documents: docMap
      }
    });
  } catch (err) {
    console.error('Get registration error:', err);
    res.status(500).json({ error: 'Gagal memuat data pendaftaran.' });
  }
});

// PUT /api/student/registration (Update Isian Formulir)
router.put('/registration', (req, res) => {
  try {
    const reg = getStudentRegistration(req.user.id);
    if (!reg) {
      return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    }

    // Business rule: Form can only be edited when Draft or Needs Revision
    if (reg.status !== 'Draft' && reg.status !== 'Needs Revision') {
      return res.status(403).json({
        error: `Formulir tidak dapat diubah karena status pendaftaran saat ini adalah "${reg.status}".`
      });
    }

    const {
      jalur,
      nik,
      nama,
      tempatLahir,
      tanggalLahir,
      jenisKelamin,
      agama,
      alamat,
      namaAyah,
      pekerjaanAyah,
      namaIbu,
      pekerjaanIbu,
      whatsappOrtu,
      sekolahAsal,
      npsnAsal,
      tahunLulus,
      nilaiRataRata
    } = req.body;

    for (const [field, maxLength] of Object.entries(textLimits)) {
      const value = req.body[field];
      if (value !== undefined && (typeof value !== 'string' || value.length > maxLength)) {
        return res.status(400).json({ error: `Format atau panjang field ${field} tidak valid.` });
      }
    }
    if (nik && !/^\d{16}$/.test(nik)) {
      return res.status(400).json({ error: 'NIK harus terdiri dari tepat 16 digit angka.' });
    }
    if (jalur && !['Reguler', 'Prestasi', 'Afirmasi'].includes(jalur)) {
      return res.status(400).json({ error: 'Jalur pendaftaran tidak valid.' });
    }
    if (jenisKelamin && !['Laki-laki', 'Perempuan'].includes(jenisKelamin)) {
      return res.status(400).json({ error: 'Jenis kelamin tidak valid.' });
    }
    if (agama && !['Islam', 'Kristen', 'Katolik', 'Hindu', 'Buddha', 'Konghucu', 'Lainnya'].includes(agama)) {
      return res.status(400).json({ error: 'Pilihan agama tidak valid.' });
    }
    if (tanggalLahir) {
      const date = new Date(`${tanggalLahir}T00:00:00.000Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalLahir) || Number.isNaN(date.getTime())
        || date.toISOString().slice(0, 10) !== tanggalLahir || date > new Date()) {
        return res.status(400).json({ error: 'Tanggal lahir tidak valid atau berada di masa depan.' });
      }
    }
    if (npsnAsal && !/^\d{8}$/.test(npsnAsal)) {
      return res.status(400).json({ error: 'NPSN harus terdiri dari 8 digit angka.' });
    }
    if (tahunLulus && !/^\d{4}$/.test(tahunLulus)) {
      return res.status(400).json({ error: 'Tahun lulus harus terdiri dari 4 digit.' });
    }
    if (whatsappOrtu && !/^\+?[\d\s().-]{8,25}$/.test(whatsappOrtu)) {
      return res.status(400).json({ error: 'Nomor WhatsApp hanya boleh berisi angka dan pemisah nomor yang valid.' });
    }
    if (nilaiRataRata !== undefined && nilaiRataRata !== '') {
      const score = Number(nilaiRataRata);
      if (!Number.isFinite(score) || score < 0 || score > 100) {
        return res.status(400).json({ error: 'Nilai rata-rata harus berada di antara 0 dan 100.' });
      }
    }

    db.exec('BEGIN IMMEDIATE');
    try {

    // 1. Update registration jalur
    if (jalur) {
      db.prepare('UPDATE registrations SET jalur = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(jalur, reg.id);
    }

    // 2. Upsert Student Profile
    const existingStudent = db.prepare('SELECT id FROM student_profiles WHERE registration_id = ?').get(reg.id);
    if (existingStudent) {
      db.prepare(`
        UPDATE student_profiles
        SET nik = ?, nama_lengkap = ?, tempat_lahir = ?, tanggal_lahir = ?, jenis_kelamin = ?, agama = ?, alamat_lengkap = ?
        WHERE registration_id = ?
      `).run(nik || '', nama || req.user.nama, tempatLahir || '', tanggalLahir || '', jenisKelamin || null, agama || null, alamat || '', reg.id);
    } else {
      db.prepare(`
        INSERT INTO student_profiles (id, registration_id, nik, nama_lengkap, tempat_lahir, tanggal_lahir, jenis_kelamin, agama, alamat_lengkap)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), reg.id, nik || '', nama || req.user.nama, tempatLahir || '', tanggalLahir || '', jenisKelamin || null, agama || null, alamat || '');
    }

    // 3. Upsert Parent Profile
    const existingParent = db.prepare('SELECT id FROM parent_profiles WHERE registration_id = ?').get(reg.id);
    if (existingParent) {
      db.prepare(`
        UPDATE parent_profiles
        SET nama_ayah = ?, pekerjaan_ayah = ?, nama_ibu = ?, pekerjaan_ibu = ?, no_whatsapp = ?
        WHERE registration_id = ?
      `).run(namaAyah || '', pekerjaanAyah || '', namaIbu || '', pekerjaanIbu || '', whatsappOrtu || '', reg.id);
    } else {
      db.prepare(`
        INSERT INTO parent_profiles (id, registration_id, nama_ayah, pekerjaan_ayah, nama_ibu, pekerjaan_ibu, no_whatsapp)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), reg.id, namaAyah || '', pekerjaanAyah || '', namaIbu || '', pekerjaanIbu || '', whatsappOrtu || '');
    }

    // 4. Upsert School Origin
    const existingSchool = db.prepare('SELECT id FROM school_origins WHERE registration_id = ?').get(reg.id);
    if (existingSchool) {
      db.prepare(`
        UPDATE school_origins
        SET nama_sekolah = ?, npsn = ?, tahun_lulus = ?, nilai_rata_rata = ?
        WHERE registration_id = ?
      `).run(sekolahAsal || '', npsnAsal || '', tahunLulus || '', nilaiRataRata === undefined || nilaiRataRata === '' ? null : Number(nilaiRataRata), reg.id);
    } else {
      db.prepare(`
        INSERT INTO school_origins (id, registration_id, nama_sekolah, npsn, tahun_lulus, nilai_rata_rata)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(crypto.randomUUID(), reg.id, sekolahAsal || '', npsnAsal || '', tahunLulus || '', nilaiRataRata === undefined || nilaiRataRata === '' ? null : Number(nilaiRataRata));
    }

      db.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'UPDATE_REGISTRATION_DRAFT', ?, 'Siswa memperbarui draf pendaftaran', ?)
      `).run(req.user.id, reg.id, req.ip);
      db.exec('COMMIT');
      res.json({ message: 'Formulir berhasil disimpan.' });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } catch (err) {
    console.error('Update registration error:', err);
    res.status(500).json({ error: 'Gagal memperbarui formulir pendaftaran.' });
  }
});

// POST /api/student/submit (Finalisasi Pengiriman Pendaftaran)
router.post('/submit', (req, res) => {
  try {
    const reg = getStudentRegistration(req.user.id);
    if (!reg) {
      return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    }

    if (reg.status !== 'Draft' && reg.status !== 'Needs Revision') {
      return res.status(400).json({ error: `Pendaftaran sudah dikirim sebelumnya (status saat ini: ${reg.status}).` });
    }

    // Verify all 4 documents uploaded
    const docCount = db.prepare(`
      SELECT COUNT(DISTINCT document_type) as count
      FROM uploaded_documents
      WHERE registration_id = ?
    `).get(reg.id).count;

    if (docCount < 4) {
      return res.status(400).json({
        error: `Seluruh 4 berkas wajib diunggah sebelum pengiriman final (saat ini terunggah: ${docCount} dari 4 berkas).`
      });
    }

    const profile = db.prepare(`
      SELECT sp.nik, sp.nama_lengkap, sp.tempat_lahir, sp.tanggal_lahir, sp.jenis_kelamin, sp.agama, sp.alamat_lengkap,
             pp.nama_ayah, pp.pekerjaan_ayah, pp.nama_ibu, pp.pekerjaan_ibu, pp.no_whatsapp,
             so.nama_sekolah, so.tahun_lulus, so.nilai_rata_rata
      FROM registrations r
      LEFT JOIN student_profiles sp ON sp.registration_id = r.id
      LEFT JOIN parent_profiles pp ON pp.registration_id = r.id
      LEFT JOIN school_origins so ON so.registration_id = r.id
      WHERE r.id = ?
    `).get(reg.id);
    if (!profile || !/^\d{16}$/.test(profile.nik || '') || !profile.nama_lengkap || !profile.tempat_lahir
      || !profile.tanggal_lahir || !profile.jenis_kelamin || !profile.agama || !profile.alamat_lengkap
      || !profile.nama_ayah || !profile.pekerjaan_ayah || !profile.nama_ibu || !profile.pekerjaan_ibu
      || !/^\+?[\d\s().-]{8,25}$/.test(profile.no_whatsapp || '')
      || !profile.nama_sekolah || !profile.tahun_lulus
      || !Number.isFinite(profile.nilai_rata_rata) || profile.nilai_rata_rata < 0 || profile.nilai_rata_rata > 100) {
      return res.status(400).json({ error: 'Lengkapi biodata, data orang tua, sekolah asal, dan nilai dengan benar sebelum mengirim pendaftaran.' });
    }

    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db.prepare(`
        UPDATE registrations
        SET status = 'Submitted', submitted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status IN ('Draft', 'Needs Revision')
      `).run(reg.id);
      if (result.changes !== 1) {
        const error = new Error('Status pendaftaran berubah. Muat ulang halaman dan periksa status terbaru.');
        error.statusCode = 409;
        throw error;
      }
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'SUBMIT_REGISTRATION', ?, 'Pendaftaran berhasil dikirim oleh siswa', ?)
      `).run(req.user.id, reg.id, req.ip);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    res.json({ message: 'Pendaftaran berhasil dikirim ke Panitia PPDB.', status: 'Submitted' });
  } catch (err) {
    console.error('Submit registration error:', err);
    res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Gagal mengirim pendaftaran.' });
  }
});

// POST /api/student/upload (Unggah Berkas Persyaratan)
router.post('/upload', uploadDocument.single('file'), (req, res) => {
  let persisted = false;
  const discardUpload = () => {
    try {
      if (req.file?.path && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    } catch (err) {
      console.error('Failed to remove rejected upload:', err.message);
    }
  };
  try {
    const reg = getStudentRegistration(req.user.id);
    if (!reg) {
      discardUpload();
      return res.status(404).json({ error: 'Data pendaftaran tidak ditemukan.' });
    }

    if (reg.status !== 'Draft' && reg.status !== 'Needs Revision') {
      discardUpload();
      return res.status(403).json({ error: 'Unggah berkas tidak diizinkan pada status saat ini.' });
    }

    const { documentType } = req.body;
    if (!['kk', 'akta', 'pasfoto', 'skl'].includes(documentType)) {
      discardUpload();
      return res.status(400).json({ error: 'Tipe dokumen tidak valid (harus: kk, akta, pasfoto, atau skl).' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Berkas tidak ditemukan dalam permintaan.' });
    }

    const ext = path.extname(req.file.originalname).toLowerCase();
    const header = fs.readFileSync(req.file.path).subarray(0, 8);
    const validPdf = ext === '.pdf' && req.file.mimetype === 'application/pdf' && header.subarray(0, 5).toString() === '%PDF-';
    const validJpeg = ['.jpg', '.jpeg'].includes(ext) && ['image/jpeg', 'image/jpg'].includes(req.file.mimetype)
      && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    const validPng = ext === '.png' && req.file.mimetype === 'image/png'
      && header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    if (!validPdf && !validJpeg && !validPng) {
      discardUpload();
      return res.status(400).json({ error: 'Isi berkas tidak cocok dengan format PDF, JPG, atau PNG yang diizinkan.' });
    }

    const oldDoc = db.prepare('SELECT file_path FROM uploaded_documents WHERE registration_id = ? AND document_type = ?').get(reg.id, documentType);
    const docId = crypto.randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('DELETE FROM uploaded_documents WHERE registration_id = ? AND document_type = ?').run(reg.id, documentType);
      db.prepare(`
        INSERT INTO uploaded_documents (id, registration_id, document_type, file_path, file_name, file_size, mime_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(docId, reg.id, documentType, req.file.filename, req.file.originalname, req.file.size, req.file.mimetype);
      db.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'UPLOAD_REGISTRATION_DOCUMENT', ?, ?, ?)
      `).run(req.user.id, reg.id, `Dokumen ${documentType} diunggah`, req.ip);
      db.exec('COMMIT');
      persisted = true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (oldDoc?.file_path) {
      const oldPath = path.join(req.file.destination, path.basename(oldDoc.file_path));
      try {
        if (oldPath !== req.file.path && fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
      } catch (err) {
        console.error('Failed to remove replaced upload:', err.message);
      }
    }

    res.json({
      message: `Berkas ${documentType.toUpperCase()} berhasil diunggah.`,
      document: {
        id: docId,
        documentType,
        fileName: req.file.originalname,
        fileSize: req.file.size
      }
    });
  } catch (err) {
    if (!persisted) discardUpload();
    console.error('Upload document error:', err);
    res.status(500).json({ error: err.message || 'Gagal mengunggah berkas.' });
  }
});

export default router;
