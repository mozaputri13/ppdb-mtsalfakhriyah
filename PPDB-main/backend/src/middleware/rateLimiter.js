import crypto from 'node:crypto';
import { db } from '../db/database.js';

export function rateLimiter({
  maxAttempts = 20,
  windowMs = 10 * 60 * 1000,
  identityMaxAttempts = maxAttempts,
  message = 'Terlalu banyak percobaan. Tunggu beberapa menit sebelum mencoba lagi.'
} = {}) {
  return async (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const identity = typeof req.body?.nisn === 'string'
      ? req.body.nisn.trim()
      : typeof req.body?.email === 'string'
        ? req.body.email.trim().toLowerCase()
        : '';
    const ipKey = `auth:ip:${crypto.createHash('sha256').update(ip).digest('hex')}`;
    const keys = [{ key: ipKey, limit: maxAttempts }];
    if (identity) {
      const identityHash = crypto.createHash('sha256').update(identity).digest('hex');
      keys.push({ key: `auth:identity:${identityHash}`, limit: identityMaxAttempts });
    }

    try {
      let retryAt = 0;
      let blocked = false;
      for (const item of keys) {
        const result = await db.consumeRateLimit(item.key, item.limit, windowMs);
        if (!result.allowed) {
          blocked = true;
          retryAt = Math.max(retryAt, result.retryAt);
        }
      }
      if (blocked) {
        return res.status(429).json({
          error: message,
          retryAfterMinutes: Math.max(1, Math.ceil((retryAt - Date.now()) / 60000))
        });
      }
      next();
    } catch (error) {
      console.error('Rate limit store error:', error.message);
      return res.status(503).json({ error: 'Layanan autentikasi sedang sibuk. Silakan coba lagi sebentar.' });
    }
  };
}
