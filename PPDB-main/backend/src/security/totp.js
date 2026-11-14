import crypto from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function keyFromEnvironment() {
  const value = process.env.MFA_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) {
    throw new Error('MFA_ENCRYPTION_KEY harus berisi 64 karakter hex (32 byte).');
  }
  return Buffer.from(value, 'hex');
}

export function generateTotpSecret() {
  const bytes = crypto.randomBytes(20);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
}

function decodeBase32(secret) {
  let bits = 0;
  let value = 0;
  const output = [];
  for (const char of secret.toUpperCase().replace(/=+$/g, '')) {
    const digit = BASE32.indexOf(char);
    if (digit < 0) throw new Error('Secret TOTP tidak valid.');
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function encryptTotpSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFromEnvironment(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptTotpSecret(value) {
  const [ivHex, tagHex, ciphertextHex] = String(value || '').split(':');
  if (!ivHex || !tagHex || !ciphertextHex) throw new Error('Data MFA tersimpan tidak valid.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyFromEnvironment(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertextHex, 'hex')), decipher.final()]).toString('utf8');
}

function totpCode(secret, counter) {
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', decodeBase32(secret)).update(counterBytes).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotp(secret, input, now = Date.now()) {
  if (!/^\d{6}$/.test(String(input || ''))) return null;
  const currentCounter = Math.floor(now / 30_000);
  const submitted = Buffer.from(String(input));
  for (const counter of [currentCounter - 1, currentCounter, currentCounter + 1]) {
    const expected = Buffer.from(totpCode(secret, counter));
    if (crypto.timingSafeEqual(submitted, expected)) return counter;
  }
  return null;
}

export function createOtpAuthUri(email, secret) {
  const issuer = 'PPDB Panitia';
  const label = encodeURIComponent(`${issuer}:${email}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}
