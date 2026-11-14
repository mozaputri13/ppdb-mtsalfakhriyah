-- PPDB production schema. Apply once in the Supabase SQL Editor before deploying.
-- This project uses the server-side Express API; browser clients do not access these tables.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nisn varchar(10) UNIQUE,
  email varchar(254) NOT NULL,
  nama varchar(150) NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('student', 'admin')),
  is_active boolean NOT NULL DEFAULT true,
  mfa_secret_ciphertext text,
  mfa_enabled boolean NOT NULL DEFAULT false,
  last_totp_counter bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (role <> 'student' OR nisn ~ '^[0-9]{10}$'),
  CHECK (role <> 'admin' OR nisn IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON public.users (lower(email));

CREATE TABLE IF NOT EXISTS public.registrations (
  id varchar(40) PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES public.users(id) ON DELETE CASCADE,
  jalur text NOT NULL CHECK (jalur IN ('Reguler', 'Prestasi', 'Afirmasi')),
  status text NOT NULL CHECK (status IN ('Draft', 'Submitted', 'Under Review', 'Needs Revision', 'Verified', 'Accepted', 'Not Accepted')),
  revisi_notes text NOT NULL DEFAULT '',
  verified_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  verified_at timestamptz,
  submitted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.student_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id varchar(40) NOT NULL UNIQUE REFERENCES public.registrations(id) ON DELETE CASCADE,
  nik varchar(16) NOT NULL DEFAULT '',
  nama_lengkap varchar(150) NOT NULL,
  tempat_lahir varchar(100),
  tanggal_lahir date,
  jenis_kelamin text CHECK (jenis_kelamin IN ('Laki-laki', 'Perempuan')),
  agama varchar(30),
  alamat_lengkap text
);

CREATE TABLE IF NOT EXISTS public.parent_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id varchar(40) NOT NULL UNIQUE REFERENCES public.registrations(id) ON DELETE CASCADE,
  nama_ayah varchar(150),
  pekerjaan_ayah varchar(100),
  nama_ibu varchar(150),
  pekerjaan_ibu varchar(100),
  no_whatsapp varchar(20)
);

CREATE TABLE IF NOT EXISTS public.school_origins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id varchar(40) NOT NULL UNIQUE REFERENCES public.registrations(id) ON DELETE CASCADE,
  nama_sekolah varchar(200),
  npsn varchar(8),
  tahun_lulus varchar(4),
  nilai_rata_rata numeric(5,2) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.uploaded_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id varchar(40) NOT NULL REFERENCES public.registrations(id) ON DELETE CASCADE,
  document_type text NOT NULL CHECK (document_type IN ('kk', 'akta', 'pasfoto', 'skl')),
  file_path text NOT NULL UNIQUE,
  file_name varchar(255) NOT NULL,
  file_size integer NOT NULL CHECK (file_size > 0 AND file_size <= 2097152),
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  is_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (registration_id, document_type)
);

CREATE TABLE IF NOT EXISTS public.ppdb_settings (
  id smallint PRIMARY KEY CHECK (id = 1),
  academic_year varchar(10) NOT NULL,
  quota_total integer NOT NULL CHECK (quota_total >= 0),
  quota_reguler integer NOT NULL CHECK (quota_reguler >= 0),
  quota_prestasi integer NOT NULL CHECK (quota_prestasi >= 0),
  quota_afirmasi integer NOT NULL CHECK (quota_afirmasi >= 0),
  school_name varchar(200),
  school_address text,
  school_phone varchar(40),
  school_email varchar(254),
  headmaster_name varchar(150),
  headmaster_nip varchar(40),
  committee_head_name varchar(150),
  committee_head_nip varchar(40),
  decree_number varchar(100),
  decree_city varchar(100),
  registration_start date,
  registration_end date,
  announcement_date date,
  is_announcement_published boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  action varchar(100) NOT NULL,
  target_id varchar(100),
  details text,
  ip_address inet,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.app_sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  csrf_hash text NOT NULL,
  role text NOT NULL CHECK (role IN ('student', 'admin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key varchar(200) PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts > 0),
  window_started_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_registrations_status ON public.registrations(status);
CREATE INDEX IF NOT EXISTS idx_documents_registration_type ON public.uploaded_documents(registration_id, document_type);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at);
CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON public.app_sessions(user_id, revoked_at, idle_expires_at);
CREATE INDEX IF NOT EXISTS idx_rate_limit_expiry ON public.rate_limit_buckets(expires_at);

-- Sensitive records remain reachable only through the server-side API.
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parent_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.uploaded_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ppdb_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.users, public.registrations, public.student_profiles,
  public.parent_profiles, public.school_origins, public.uploaded_documents,
  public.ppdb_settings, public.audit_logs, public.app_sessions,
  public.rate_limit_buckets FROM anon, authenticated;
GRANT ALL ON public.users, public.registrations, public.student_profiles,
  public.parent_profiles, public.school_origins, public.uploaded_documents,
  public.ppdb_settings, public.audit_logs, public.app_sessions,
  public.rate_limit_buckets TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- Private bucket for identity/education documents. Do not add public read policies.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('ppdb-documents', 'ppdb-documents', false, 2097152,
        ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 2097152,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];

DELETE FROM public.rate_limit_buckets WHERE expires_at < now();
