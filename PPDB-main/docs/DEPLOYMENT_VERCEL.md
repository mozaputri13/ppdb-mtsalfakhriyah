# Panduan deployment Vercel dan Supabase

## 1. Supabase

1. Buat project Supabase khusus PPDB dan simpan kredensialnya di password manager sekolah.
2. Buka SQL Editor dan jalankan isi `supabase/migrations/20261114000100_ppdb_schema.sql`.
3. Pastikan bucket `ppdb-documents` bersifat **private**, batas file 2 MB, dan hanya mengizinkan PDF/JPG/PNG.
4. Salin connection string Supabase **transaction pooler** (port `6543`). Simpan sebagai `DATABASE_URL` di Vercel dan tambahkan `?workaround=supabase-pooler.vercel` di ujung URI (atau `&workaround=...` jika URI sudah memiliki query). Jangan gunakan database password langsung di source code.
5. Salin Project URL dan service role key untuk `SUPABASE_URL` serta `SUPABASE_SERVICE_ROLE_KEY`. Service role key hanya berada di server Vercel; jangan menambahkan key ke variabel `VITE_*`.

## 2. Vercel

1. Import repository GitHub `mozaputri13/PPDB` ke Vercel.
2. Pilih **Root Directory** `PPDB-main` dan aktifkan **Include source files outside of the Root Directory** jika Vercel menampilkannya.
3. Framework preset: Vite. Build command `npm run build`; output directory `frontend/dist`.
4. Tambahkan environment variables berikut untuk Production dan Preview yang memang digunakan:

| Variabel | Nilai |
| --- | --- |
| `NODE_ENV` | `production` |
| `DATABASE_URL` | URI Supabase transaction pooler |
| `SUPABASE_URL` | Project URL Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Secret service role Supabase |
| `SUPABASE_STORAGE_BUCKET` | `ppdb-documents` |
| `JWT_SECRET` | Secret acak minimal 32 byte |
| `MFA_ENCRYPTION_KEY` | Tepat 64 karakter hex acak (32 byte) |
| `PUBLIC_APP_URL` | Origin deployment, contoh `https://ppdb-sekolah.vercel.app` |
| `CORS_ORIGIN` | Origin yang sama dengan `PUBLIC_APP_URL` |
| `DB_POOL_SIZE` | `1` |
| `DATABASE_SSL` | `true` |

5. Deploy sebagai **Preview** lebih dulu. Pastikan `/api/health` menjawab, halaman login dapat dibuka, dan belum ada berkas/data pribadi sungguhan.
6. Buat akun admin melalui mesin tepercaya dengan akses ke Supabase. Pakai secret environment sementara, jalankan `npm run create-admin --prefix backend`, lalu hapus `PPDB_ADMIN_PASSWORD`. Pindai URI OTP satu kali pada authenticator milik panitia.
7. Cek login siswa dan admin, unggah/unduh berkas dummy, akses antar-siswa, audit log, serta pemulihan database/storage sebelum mengubah deployment menjadi Production.

## Batas kesiapan yang perlu diketahui

- Skema Supabase menjalankan Row Level Security dan tidak memberi akses tabel kepada `anon` atau `authenticated`; aplikasi berbicara ke database melalui server Express.
- Berkas berada di bucket privat. Server memeriksa kepemilikan/peran sebelum mengirim berkas; URL publik tidak dibuat.
- Session admin memakai MFA TOTP, cookie HttpOnly, idle timeout 30 menit, dan batas sesi absolut 8 jam. Sesi siswa berakhir setelah 12 jam.
- Website belum bisa menerbitkan surat keputusan sebelum sekolah mengisi identitas resmi dan data pejabat di `ppdb_settings`. Saat ini belum tersedia halaman UI untuk mengubah pengaturan PPDB itu.
- Sinkronisasi langsung Google Sheets belum dibuat. Ekspor CSV tersedia; impor CSV dan otomasi dua arah harus disepakati/dibangun sebagai pekerjaan terpisah sebelum digunakan admin.
- Deployment belum dilakukan karena akses Vercel/Supabase dan nilai rahasia production tidak tersedia di workspace ini. Jangan kirim secret melalui chat.
