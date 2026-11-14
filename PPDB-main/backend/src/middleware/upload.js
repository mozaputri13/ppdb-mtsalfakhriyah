import multer from 'multer';
import path from 'node:path';

const allowedTypes = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/jpg']);
const allowedExtensions = new Set(['.pdf', '.jpg', '.jpeg', '.png']);

const fileFilter = (req, file, callback) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (allowedTypes.has(file.mimetype) && allowedExtensions.has(ext)) return callback(null, true);
  return callback(new Error('Tipe berkas tidak diizinkan. Hanya PDF, JPG, atau PNG.'));
};

export const uploadDocument = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 2 * 1024 * 1024,
    files: 1,
    fields: 2,
    parts: 3,
    fieldNameSize: 100,
    fieldSize: 1024
  },
  fileFilter
});
