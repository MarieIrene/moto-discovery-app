/**
 * SECURE STORAGE FOR KYC DOCUMENTS (ID cards, licences...).
 *
 *  1. Files go to a PRIVATE folder that is never served publicly.
 *  2. Each file gets a random name (no personal info in file names).
 *  3. Content is encrypted with AES-256-GCM before touching the disk.
 *  4. We check the real file type from its first bytes ("magic numbers"),
 *     not just the extension/MIME the client claims.
 *  5. Only the owner driver or an admin with `kyc:read` can download, through
 *     an authenticated endpoint that decrypts on the fly.
 *
 * In production you could swap the disk for a private S3 bucket — only this
 * file would change.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env';
import { decryptBuffer, encryptBuffer, randomToken, sha256 } from '../lib/crypto';
import { AppError } from '../lib/errors';

const ALLOWED = ['image/jpeg', 'image/png', 'application/pdf'] as const;

export const kycUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.KYC_MAX_FILE_MB * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    if ((ALLOWED as readonly string[]).includes(file.mimetype)) cb(null, true);
    else cb(new AppError(400, 'UNSUPPORTED_FILE', 'Only JPEG, PNG or PDF files are allowed'));
  },
});

/** Detect real type from the first bytes of the file. */
export function sniffMime(buf: Buffer): (typeof ALLOWED)[number] | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 4 && buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (buf.length >= 4 && buf.subarray(0, 4).toString('latin1') === '%PDF') return 'application/pdf';
  return null;
}

const dir = () => path.resolve(env.KYC_STORAGE_DIR);

export async function storeKycFile(content: Buffer) {
  const mime = sniffMime(content);
  if (!mime) throw new AppError(400, 'UNSUPPORTED_FILE', 'File content is not a real JPEG, PNG or PDF');
  await fs.mkdir(dir(), { recursive: true, mode: 0o700 });
  const storageKey = `${randomToken(24)}.bin`;
  await fs.writeFile(path.join(dir(), storageKey), encryptBuffer(content, env.KYC_ENCRYPTION_KEY), { mode: 0o600 });
  return { storageKey, mimeType: mime, sha256: sha256(content), sizeBytes: content.length };
}

export async function readKycFile(storageKey: string): Promise<Buffer> {
  // storageKey comes from OUR database, but we still refuse anything path-like.
  if (!/^[A-Za-z0-9_-]+\.bin$/.test(storageKey)) throw AppError.notFound('Document');
  let payload: Buffer;
  try {
    payload = await fs.readFile(path.join(dir(), storageKey));
  } catch {
    throw new AppError(404, 'FILE_MISSING', 'The document file is not in storage (seed data has metadata only)');
  }
  return decryptBuffer(payload, env.KYC_ENCRYPTION_KEY);
}

export async function deleteKycFile(storageKey: string) {
  await fs.rm(path.join(dir(), storageKey), { force: true });
}
