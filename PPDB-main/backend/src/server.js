import express from 'express';
import cors from 'cors';
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { initDatabase } from './db/database.js';
import { seedInitialData } from './db/seed.js';

// Route imports
import authRoutes from './routes/auth.routes.js';
import studentRoutes from './routes/student.routes.js';
import adminRoutes from './routes/admin.routes.js';
import documentRoutes from './routes/document.routes.js';
import publicRoutes from './routes/public.routes.js';

const app = express();
const PORT = process.env.PORT || 3001;
app.set('trust proxy', process.env.TRUST_PROXY === 'true' || process.env.VERCEL === '1' ? 1 : false);

if (process.env.NODE_ENV === 'production') {
  const publicUrl = process.env.PUBLIC_APP_URL || '';
  const supabaseUrl = process.env.SUPABASE_URL || '';
  const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((value) => value.trim()).filter(Boolean);
  if (!/^[a-f0-9]{64}$/i.test(process.env.MFA_ENCRYPTION_KEY || '')) {
    throw new Error('MFA_ENCRYPTION_KEY production wajib berupa 64 karakter hex.');
  }
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('SUPABASE_SERVICE_ROLE_KEY wajib diisi di production.');
  if (process.env.DATABASE_SSL === 'false') throw new Error('Koneksi database wajib memakai TLS di production.');
  if (!publicUrl || new URL(publicUrl).protocol !== 'https:') throw new Error('PUBLIC_APP_URL production wajib memakai HTTPS.');
  if (!supabaseUrl || new URL(supabaseUrl).protocol !== 'https:') throw new Error('SUPABASE_URL production wajib memakai HTTPS.');
  if (corsOrigins.length && !corsOrigins.includes(new URL(publicUrl).origin)) {
    throw new Error('CORS_ORIGIN harus mencakup origin PUBLIC_APP_URL.');
  }
}

// CORS configuration: local development origins, or explicitly configured production origins.
const allowedOrigins = process.env.NODE_ENV === 'production'
  ? (process.env.CORS_ORIGIN || '').split(',').map((origin) => origin.trim()).filter(Boolean)
  : [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:3000',
    'http://127.0.0.1:3000'
  ];

app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, false);
  },
  credentials: true
}));

// Security headers middleware
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    time: new Date().toISOString(), 
    service: 'PPDB Backend API',
    version: '1.0.0'
  });
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/public', publicRoutes);

// 404 handler untuk endpoint tak dikenal
app.use('/api/*', (req, res) => {
  res.status(404).json({ error: 'Endpoint API tidak ditemukan.' });
});

// Centralized error handling middleware
app.use((err, req, res, next) => {
  console.error(`[${new Date().toISOString()}] Error ${req.method} ${req.originalUrl}:`, err.message);

  if (err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: 'Ukuran berkas melebihi batas maksimal 2 MB.' });
  }

  // Lindungi agar detail stack trace tidak bocor ke client di mode non-development
  const message = err.status && err.status < 500 
    ? err.message 
    : 'Terjadi kesalahan sistem internal pada server PPDB. Silakan hubungi panitia jika kendala berlanjut.';

  res.status(err.status || 500).json({ error: message });
});

async function start() {
  try {
    await initDatabase();
    if (process.env.NODE_ENV !== 'production') {
      await seedInitialData();
    }
    app.listen(PORT, () => {
      console.log(`\n======================================================`);
      console.log(`🚀 PPDB Backend Server berjalan di http://localhost:${PORT}`);
      console.log(`📡 API Endpoints tersedia pada http://localhost:${PORT}/api`);
      console.log(`======================================================\n`);
    });
  } catch (err) {
    console.error('Gagal menjalankan server:', err);
    process.exit(1);
  }
}

export default app;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start();
}
