/**
 * Small crypto helpers built on Node's built-in `crypto` module.
 */
import crypto from 'node:crypto';

/** One-way fingerprint. Used to store refresh tokens and OTP codes safely. */
export const sha256 = (value: string | Buffer) => crypto.createHash('sha256').update(value).digest('hex');

/** Cryptographically secure random string (for refresh tokens, file names). */
export const randomToken = (bytes = 48) => crypto.randomBytes(bytes).toString('base64url');

/** Secure random 6-digit OTP code. */
export const randomOtp = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

/** Compare two strings in constant time (prevents timing attacks). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/**
 * AES-256-GCM encryption for KYC files. Output layout:
 *   [12-byte IV][16-byte auth tag][encrypted bytes]
 * GCM also detects tampering: decrypting a modified file throws.
 */
export function encryptBuffer(plain: Buffer, keyHex: string): Buffer {
  const key = Buffer.from(keyHex, 'hex');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function decryptBuffer(payload: Buffer, keyHex: string): Buffer {
  const key = Buffer.from(keyHex, 'hex');
  const iv = payload.subarray(0, 12);
  const tag = payload.subarray(12, 28);
  const data = payload.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]);
}
