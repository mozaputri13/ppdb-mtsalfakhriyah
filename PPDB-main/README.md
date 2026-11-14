# PPDB MTs Al-Fakhiriyah Pasirpulus Jampangkulon

Aplikasi PPDB berbasis React + Vite dan Express. Data production disimpan di Supabase PostgreSQL, sedangkan berkas pendaftar disimpan di bucket Supabase Storage privat. Proyek ini terpisah dari folder aplikasi lain di repository.

## Menjalankan di komputer lokal

Gunakan Node.js 22.13 atau lebih baru.

```powershell
npm install
Copy-Item backend/.env.example backend/.env
npm run dev
```

Frontend berjalan di `http://localhost:5173`; API berjalan di `http://localhost:3001`. Tanpa `DATABASE_URL`, backend memakai SQLite lokal. Untuk membuat akun demo lokal, isi `PPDB_DEMO_PASSWORD` di `backend/.env` dengan minimal 12 karakter lalu jalankan ulang server. Seeder tidak membuat akun admin.

## Database Supabase

1. Buat proyek Supabase untuk PPDB.
2. Jalankan SQL pada `supabase/migrations/20261114000100_ppdb_schema.sql` satu kali melalui SQL Editor.
3. Gunakan URI **transaction pooler** Supabase pada `DATABASE_URL` di deployment; jangan taruh URI atau service role key di frontend.
4. Atur `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `JWT_SECRET`, dan `MFA_ENCRYPTION_KEY` di Vercel. Buat nilai acak terpisah untuk JWT dan MFA.
5. Buat akun panitia dengan `PPDB_ADMIN_EMAIL`, `PPDB_ADMIN_PASSWORD`, dan `PPDB_ADMIN_NAME`, lalu jalankan `npm run create-admin --prefix backend` sekali dari lingkungan tepercaya yang sudah terhubung ke Supabase. Pindai URI OTP yang ditampilkan ke aplikasi autentikator; URI hanya ditampilkan satu kali.

Jangan mengunggah data asli sampai akun admin, MFA, variabel rahasia, dan kebijakan privasi sekolah selesai diverifikasi.

## Deploy Vercel

Atur **Root Directory** project Vercel ke folder `PPDB-main`, biarkan opsi include files diaktifkan, lalu masukkan environment variables production/preview yang dibutuhkan. Konfigurasi build dan routing ada di `vercel.json`. Baca `docs/DEPLOYMENT_VERCEL.md` untuk daftar variabel dan langkah deploy.

## Data sekolah

Logo dan foto beranda berasal dari sekolah. Jadwal, kuota, alamat, kontak, biaya, dan identitas pejabat laporan resmi belum dianggap tersedia sampai diisi dengan data yang disahkan sekolah. Jangan memasukkan data contoh ke produksi.
