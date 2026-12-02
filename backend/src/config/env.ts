/**
 * Loads environment variables from `.env` and VALIDATES them once at start-up.
 * If something important is missing (e.g. DATABASE_URL), the server refuses to
 * start with a clear message instead of crashing later in a random place.
 */
import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),

  OTP_TTL_MINUTES: z.coerce.number().int().positive().default(5),
  OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  OTP_DEV_CODE: z.string().regex(/^\d{6}$/).optional().or(z.literal('')),

  GOOGLE_CLIENT_ID: z.string().optional().default(''),

  DISCOVERY_DEFAULT_RADIUS_KM: z.coerce.number().positive().default(3),
  DISCOVERY_MAX_RADIUS_KM: z.coerce.number().positive().default(20),
  LOCATION_STALE_MINUTES: z.coerce.number().int().positive().default(5),

  // Passenger live location: shared with a driver for this long after the
  // passenger calls/messages them, and counts as "live" for this many minutes.
  PASSENGER_SHARE_WINDOW_MINUTES: z.coerce.number().int().positive().default(120),
  PASSENGER_LOCATION_STALE_MINUTES: z.coerce.number().int().positive().default(2),

  KYC_STORAGE_DIR: z.string().default('./storage/kyc'),
  KYC_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'KYC_ENCRYPTION_KEY must be 64 hex characters'),
  KYC_MAX_FILE_MB: z.coerce.number().positive().default(5),

  CORS_ORIGINS: z.string().default('*'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('❌ Invalid environment configuration:\n', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const raw = parsed.data;

if (raw.NODE_ENV === 'production' && raw.OTP_DEV_CODE) {
  // eslint-disable-next-line no-console
  console.error('❌ OTP_DEV_CODE must be empty in production');
  process.exit(1);
}

export const env = {
  ...raw,
  OTP_DEV_CODE: raw.OTP_DEV_CODE || undefined,
  isProduction: raw.NODE_ENV === 'production',
  isTest: raw.NODE_ENV === 'test',
  corsOrigins: raw.CORS_ORIGINS === '*' ? '*' : raw.CORS_ORIGINS.split(',').map((s) => s.trim()),
};
