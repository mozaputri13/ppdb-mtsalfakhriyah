import express from 'express';
import { db } from '../db/database.js';

const router = express.Router();

router.get('/info', async (req, res) => {
  try {
    const settings = await db.prepare('SELECT * FROM ppdb_settings WHERE id = 1').get() || {};
    res.setHeader('Cache-Control', 'public, max-age=60');
    res.json({
      school: {
        name: settings.school_name || 'MTs Al-Fakhiriyah Pasirpulus Jampangkulon',
        academicYear: settings.academic_year || null,
        address: settings.school_address || null,
        phone: settings.school_phone || null,
        email: settings.school_email || null,
        schedule: {
          start: settings.registration_start || null,
          end: settings.registration_end || null,
          announcementDate: settings.announcement_date || null
        },
        quota: {
          total: settings.quota_total ?? null,
          reguler: settings.quota_reguler ?? null,
          prestasi: settings.quota_prestasi ?? null,
          afirmasi: settings.quota_afirmasi ?? null
        }
      }
    });
  } catch (err) {
    console.error('Public info error:', err.message);
    res.status(500).json({ error: 'Gagal memuat informasi publik.' });
  }
});

router.get('/announcement', async (req, res) => {
  try {
    const settings = await db.prepare('SELECT is_announcement_published FROM ppdb_settings WHERE id = 1').get();
    const isPublished = settings && (settings.is_announcement_published === true || settings.is_announcement_published === 1);
    if (!isPublished) {
      return res.json({ isPublished: false, message: 'Pengumuman resmi kelulusan PPDB belum diterbitkan oleh panitia.' });
    }

    const acceptedList = await db.prepare(`
      SELECT r.id AS no_pendaftaran,
        substr(u.nisn, 1, 6) || '****' AS nisn_masked,
        sp.nama_lengkap, so.nama_sekolah AS sekolah_asal, r.jalur
      FROM registrations r
      JOIN users u ON r.user_id = u.id
      JOIN student_profiles sp ON r.id = sp.registration_id
      JOIN school_origins so ON r.id = so.registration_id
      WHERE r.status = 'Accepted'
      ORDER BY so.nilai_rata_rata DESC
    `).all();

    res.json({ isPublished: true, acceptedCount: acceptedList.length, applicants: acceptedList });
  } catch (err) {
    console.error('Public announcement error:', err.message);
    res.status(500).json({ error: 'Gagal memuat pengumuman publik.' });
  }
});

export default router;
