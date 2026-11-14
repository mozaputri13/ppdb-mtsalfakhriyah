import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const transactionContext = new AsyncLocalStorage();
const isPostgres = Boolean(process.env.DATABASE_URL);

if (process.env.NODE_ENV === 'production' && !isPostgres) {
  throw new Error('DATABASE_URL PostgreSQL wajib diisi untuk production. SQLite lokal tidak dapat digunakan di serverless.');
}

const pool = isPostgres
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number.parseInt(process.env.DB_POOL_SIZE || '1', 10),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
      ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: true }
    })
  : null;

const dataDir = path.resolve(__dirname, '../../data');
if (!isPostgres && !fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const sqlite = isPostgres ? null : new DatabaseSync(path.join(dataDir, 'ppdb.db'));
if (sqlite) {
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;
  `);
}

let sqliteTransactionTail = Promise.resolve();
let nextRateLimitCleanup = 0;

function postgresSql(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

async function execute(sql, params = []) {
  const transaction = transactionContext.getStore();
  if (isPostgres) {
    const executor = transaction?.client || pool;
    return executor.query(postgresSql(sql), params);
  }

  if (!transaction?.sqliteTransaction) await sqliteTransactionTail;
  const statement = sqlite.prepare(sql);
  if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql)) {
    const rows = statement.all(...params);
    return { rows, rowCount: rows.length, changes: rows.length };
  }
  const result = statement.run(...params);
  return { rows: [], rowCount: result.changes, changes: result.changes, lastInsertRowid: result.lastInsertRowid };
}

export const db = {
  prepare(sql) {
    return {
      async get(...params) {
        const result = await execute(sql, params);
        return result.rows[0];
      },
      async all(...params) {
        const result = await execute(sql, params);
        return result.rows;
      },
      async run(...params) {
        const result = await execute(sql, params);
        return { changes: result.rowCount, lastInsertRowid: result.lastInsertRowid };
      }
    };
  },

  async exec(sql) {
    if (isPostgres) {
      const transaction = transactionContext.getStore();
      return (transaction?.client || pool).query(sql);
    }
    if (!transactionContext.getStore()?.sqliteTransaction) await sqliteTransactionTail;
    return sqlite.exec(sql);
  },

  async transaction(callback) {
    if (isPostgres) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await transactionContext.run({ client }, () => callback(db));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }

    const previous = sqliteTransactionTail;
    let release;
    sqliteTransactionTail = new Promise((resolve) => { release = resolve; });
    await previous;
    sqlite.exec('BEGIN IMMEDIATE');
    try {
      const result = await transactionContext.run({ sqliteTransaction: true }, () => callback(db));
      sqlite.exec('COMMIT');
      return result;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    } finally {
      release();
    }
  },

  async consumeRateLimit(key, maxAttempts, windowMs) {
    if (isPostgres) {
      const now = Date.now();
      if (now >= nextRateLimitCleanup) {
        nextRateLimitCleanup = now + 5 * 60 * 1000;
        await pool.query('DELETE FROM rate_limit_buckets WHERE expires_at < now()');
      }
      const result = await pool.query(`
        INSERT INTO rate_limit_buckets (bucket_key, attempts, window_started_at, expires_at)
        VALUES ($1, 1, to_timestamp($2 / 1000.0), to_timestamp(($2 + $3) / 1000.0))
        ON CONFLICT (bucket_key) DO UPDATE SET
          attempts = CASE
            WHEN rate_limit_buckets.expires_at <= to_timestamp($2 / 1000.0) THEN 1
            ELSE rate_limit_buckets.attempts + 1
          END,
          window_started_at = CASE
            WHEN rate_limit_buckets.expires_at <= to_timestamp($2 / 1000.0) THEN to_timestamp($2 / 1000.0)
            ELSE rate_limit_buckets.window_started_at
          END,
          expires_at = CASE
            WHEN rate_limit_buckets.expires_at <= to_timestamp($2 / 1000.0) THEN to_timestamp(($2 + $3) / 1000.0)
            ELSE rate_limit_buckets.expires_at
          END
        RETURNING attempts, expires_at
      `, [key, now, windowMs]);
      return { allowed: result.rows[0].attempts <= maxAttempts, retryAt: new Date(result.rows[0].expires_at).getTime() };
    }

    const now = Date.now();
    const stored = sqlite.prepare('SELECT attempts, expires_at FROM rate_limit_buckets WHERE bucket_key = ?').get(key);
    const windowExpired = !stored || Date.parse(stored.expires_at) <= now;
    const attempts = windowExpired ? 1 : stored.attempts + 1;
    const retryAt = windowExpired ? now + windowMs : Date.parse(stored.expires_at);
    sqlite.prepare(`
      INSERT INTO rate_limit_buckets (bucket_key, attempts, expires_at)
      VALUES (?, ?, ?)
      ON CONFLICT(bucket_key) DO UPDATE SET attempts = excluded.attempts, expires_at = excluded.expires_at
    `).run(key, attempts, new Date(retryAt).toISOString());
    return { allowed: attempts <= maxAttempts, retryAt };
  }
};

export const usingPostgres = isPostgres;

export async function initDatabase() {
  if (isPostgres) return;

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, nisn TEXT UNIQUE, email TEXT UNIQUE, nama TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('student', 'admin')),
      is_active INTEGER DEFAULT 1, mfa_secret_ciphertext TEXT, mfa_enabled INTEGER DEFAULT 0, last_totp_counter INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS registrations (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE, jalur TEXT NOT NULL CHECK(jalur IN ('Reguler', 'Prestasi', 'Afirmasi')),
      status TEXT NOT NULL CHECK(status IN ('Draft', 'Submitted', 'Under Review', 'Needs Revision', 'Verified', 'Accepted', 'Not Accepted')),
      revisi_notes TEXT DEFAULT '', verified_by TEXT, verified_at TEXT, submitted_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS student_profiles (
      id TEXT PRIMARY KEY, registration_id TEXT UNIQUE NOT NULL, nik TEXT NOT NULL, nama_lengkap TEXT NOT NULL,
      tempat_lahir TEXT, tanggal_lahir TEXT, jenis_kelamin TEXT CHECK(jenis_kelamin IN ('Laki-laki', 'Perempuan')),
      agama TEXT, alamat_lengkap TEXT, FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS parent_profiles (
      id TEXT PRIMARY KEY, registration_id TEXT UNIQUE NOT NULL, nama_ayah TEXT, pekerjaan_ayah TEXT,
      nama_ibu TEXT, pekerjaan_ibu TEXT, no_whatsapp TEXT,
      FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS school_origins (
      id TEXT PRIMARY KEY, registration_id TEXT UNIQUE NOT NULL, nama_sekolah TEXT, npsn TEXT,
      tahun_lulus TEXT, nilai_rata_rata REAL DEFAULT 0.0,
      FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS uploaded_documents (
      id TEXT PRIMARY KEY, registration_id TEXT NOT NULL,
      document_type TEXT NOT NULL CHECK(document_type IN ('kk', 'akta', 'pasfoto', 'skl')),
      file_path TEXT NOT NULL, file_name TEXT NOT NULL, file_size INTEGER NOT NULL, mime_type TEXT NOT NULL,
      is_verified INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (registration_id) REFERENCES registrations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS ppdb_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), academic_year TEXT NOT NULL, quota_total INTEGER NOT NULL,
      quota_reguler INTEGER NOT NULL, quota_prestasi INTEGER NOT NULL, quota_afirmasi INTEGER NOT NULL,
      school_name TEXT, school_address TEXT, school_phone TEXT, school_email TEXT,
      headmaster_name TEXT, headmaster_nip TEXT, committee_head_name TEXT, committee_head_nip TEXT,
      decree_number TEXT, decree_city TEXT,
      registration_start TEXT, registration_end TEXT, announcement_date TEXT,
      is_announcement_published INTEGER DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT, action TEXT NOT NULL,
      target_id TEXT, details TEXT, ip_address TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS app_sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, csrf_hash TEXT NOT NULL, role TEXT NOT NULL,
      created_at TEXT NOT NULL, last_activity_at TEXT NOT NULL, idle_expires_at TEXT NOT NULL,
      absolute_expires_at TEXT NOT NULL, revoked_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS rate_limit_buckets (
      bucket_key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations(status);
    CREATE INDEX IF NOT EXISTS idx_documents_registration_type ON uploaded_documents(registration_id, document_type);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_user_active ON app_sessions(user_id, revoked_at, idle_expires_at);
  `);

  const columns = new Set(sqlite.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  if (!columns.has('mfa_secret_ciphertext')) sqlite.exec('ALTER TABLE users ADD COLUMN mfa_secret_ciphertext TEXT');
  if (!columns.has('mfa_enabled')) sqlite.exec('ALTER TABLE users ADD COLUMN mfa_enabled INTEGER DEFAULT 0');
  if (!columns.has('last_totp_counter')) sqlite.exec('ALTER TABLE users ADD COLUMN last_totp_counter INTEGER');
  const settingColumns = new Set(sqlite.prepare('PRAGMA table_info(ppdb_settings)').all().map((column) => column.name));
  for (const [name, type] of [
    ['school_name', 'TEXT'], ['school_address', 'TEXT'], ['school_phone', 'TEXT'], ['school_email', 'TEXT'],
    ['headmaster_name', 'TEXT'], ['headmaster_nip', 'TEXT'], ['committee_head_name', 'TEXT'],
    ['committee_head_nip', 'TEXT'], ['decree_number', 'TEXT'], ['decree_city', 'TEXT']
  ]) {
    if (!settingColumns.has(name)) sqlite.exec(`ALTER TABLE ppdb_settings ADD COLUMN ${name} ${type}`);
  }
}

export async function closeDatabase() {
  if (pool) await pool.end();
  if (sqlite) sqlite.close();
}
