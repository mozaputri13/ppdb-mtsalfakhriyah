import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const localStorage = path.resolve(__dirname, '../../storage/documents');
const bucket = process.env.SUPABASE_STORAGE_BUCKET || 'ppdb-documents';
const supabaseUrl = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const remoteStorageEnabled = Boolean(process.env.DATABASE_URL);

function storagePath(pathname) {
  return pathname.split('/').map(encodeURIComponent).join('/');
}

function supabaseHeaders(extra = {}) {
  if (!supabaseUrl || !serviceRoleKey) throw new Error('SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY wajib diatur untuk penyimpanan dokumen.');
  return { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}`, ...extra };
}

export function createDocumentKey(registrationId, extension) {
  const safeExtension = ['.pdf', '.jpg', '.jpeg', '.png'].includes(extension) ? extension : '';
  return `${registrationId}/${crypto.randomUUID()}${safeExtension}`;
}

export async function putDocument(key, buffer, mimeType) {
  if (!remoteStorageEnabled) {
    await fs.mkdir(localStorage, { recursive: true });
    const destination = path.resolve(localStorage, key);
    if (!destination.startsWith(`${localStorage}${path.sep}`)) throw new Error('Lokasi dokumen tidak valid.');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, buffer, { flag: 'wx', mode: 0o600 });
    return;
  }

  const response = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${storagePath(key)}`, {
    method: 'POST',
    headers: supabaseHeaders({ 'Content-Type': mimeType, 'x-upsert': 'false', 'Cache-Control': 'no-store' }),
    body: buffer
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Gagal menyimpan berkas privat (${response.status}): ${detail.slice(0, 200)}`);
  }
}

export async function getDocument(key) {
  if (!remoteStorageEnabled) {
    const filePath = path.resolve(localStorage, key);
    if (!filePath.startsWith(`${localStorage}${path.sep}`)) throw new Error('Lokasi dokumen tidak valid.');
    return fs.readFile(filePath);
  }

  const response = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${storagePath(key)}`, {
    headers: supabaseHeaders({ 'Cache-Control': 'no-store' }),
    cache: 'no-store'
  });
  if (!response.ok) throw new Error(`Gagal membaca berkas privat (${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

export async function removeDocument(key) {
  if (!key) return;
  if (!remoteStorageEnabled) {
    const filePath = path.resolve(localStorage, key);
    if (!filePath.startsWith(`${localStorage}${path.sep}`)) return;
    await fs.rm(filePath, { force: true });
    return;
  }

  const response = await fetch(`${supabaseUrl}/storage/v1/object/${bucket}`, {
    method: 'DELETE',
    headers: supabaseHeaders({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }),
    body: JSON.stringify({ prefixes: [key] })
  });
  if (!response.ok && response.status !== 404) throw new Error(`Gagal menghapus berkas privat (${response.status}).`);
}
