/**
 * Runs before every test file: provides safe defaults so tests never need a
 * real .env. Integration tests use TEST_DATABASE_URL if you set it.
 */
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET ??= 'test-access-secret-test-access-secret-123';
process.env.JWT_REFRESH_SECRET ??= 'test-refresh-secret-test-refresh-secret-123';
process.env.KYC_ENCRYPTION_KEY ??= 'a'.repeat(64);
process.env.KYC_STORAGE_DIR ??= './storage/test-kyc';
process.env.OTP_DEV_CODE ??= '123456';
// ALWAYS a separate test database — the integration test empties its tables,
// so it must never point at your development data.
// Port 5433 = the built-in database of `npm run local` (if you use it),
// otherwise 5432 = Docker / your own PostgreSQL.
import fs from 'node:fs';
import path from 'node:path';
const localDb = fs.existsSync(path.resolve(__dirname, '..', '.local-db', 'data'));
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  `postgresql://moto:moto@localhost:${localDb ? 5433 : 5432}/moto_discovery_test?schema=public`;
