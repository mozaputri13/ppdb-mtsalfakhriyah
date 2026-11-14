import express from 'express';
import { db } from '../db/database.js';
import { authenticate } from '../middleware/auth.js';
import { getDocument } from '../storage/documents.js';

const router = express.Router();

router.get('/:id/download', authenticate, async (req, res) => {
  try {
    const document = await db.prepare(`
      SELECT d.*, r.user_id
      FROM uploaded_documents d
      JOIN registrations r ON d.registration_id = r.id
      WHERE d.id = ?
    `).get(req.params.id);

    if (!document) return res.status(404).json({ error: 'Dokumen tidak ditemukan.' });
    const isOwner = req.user.role === 'student' && document.user_id === req.user.id;
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      await db.prepare(`
        INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
        VALUES (?, 'UNAUTHORIZED_DOC_ACCESS_BLOCKED', ?, 'Percobaan akses dokumen orang lain diblokir', ?)
      `).run(req.user.id, document.id, req.ip || null);
      return res.status(403).json({ error: 'Dokumen ini hanya dapat dibuka oleh pemilik akun dan panitia berwenang.' });
    }

    const content = await getDocument(document.file_path);
    await db.prepare(`
      INSERT INTO audit_logs (user_id, action, target_id, details, ip_address)
      VALUES (?, 'DOWNLOAD_REGISTRATION_DOCUMENT', ?, 'Dokumen diunduh pengguna berwenang', ?)
    `).run(req.user.id, document.id, req.ip || null);

    const safeName = String(document.file_name || 'dokumen')
      .replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
      .slice(0, 180);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Content-Type', document.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return res.send(content);
  } catch (error) {
    console.error('Download document error:', error.message);
    if (error.status === 404 || error.code === 'ENOENT') return res.status(404).json({ error: 'Berkas fisik tidak tersedia.' });
    return res.status(500).json({ error: 'Gagal mengunduh dokumen.' });
  }
});

export default router;
