/**
 * Business-rule tests that need no database.
 */
import type { Driver } from '@prisma/client';
import { isAvailable, trustFor } from '../../src/modules/drivers/driver.presenter';
import { canTransition } from '../../src/modules/admin/admin.service';
import { permissionsFor } from '../../src/config/permissions';
import { encryptBuffer, decryptBuffer } from '../../src/lib/crypto';
import { sniffMime } from '../../src/services/kycStorage';
import { clampRadius } from '../../src/modules/discovery/discovery.service';

const baseDriver = (over: Partial<Driver> = {}): Driver => ({
  id: 'd1',
  userId: 'u1',
  bio: null,
  area: null,
  verificationStatus: 'UNVERIFIED',
  verificationNote: null,
  verifiedAt: null,
  isOnline: true,
  locationSharingEnabled: true,
  latitude: -1.95,
  longitude: 30.09,
  lastLocationAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  ...over,
});

describe('driver availability', () => {
  it('online + sharing + fresh GPS + active = available', () => {
    expect(isAvailable(baseDriver(), true)).toBe(true);
  });
  it('suspended account is never available', () => {
    expect(isAvailable(baseDriver(), false)).toBe(false);
  });
  it('offline driver is not available', () => {
    expect(isAvailable(baseDriver({ isOnline: false }), true)).toBe(false);
  });
  it('stale location is not available', () => {
    expect(isAvailable(baseDriver({ lastLocationAt: new Date(Date.now() - 60 * 60_000) }), true)).toBe(false);
  });
  it('location sharing off is not available', () => {
    expect(isAvailable(baseDriver({ locationSharingEnabled: false }), true)).toBe(false);
  });
  it('UNVERIFIED drivers CAN be available (shown with low trust)', () => {
    expect(isAvailable(baseDriver({ verificationStatus: 'UNVERIFIED' }), true)).toBe(true);
    expect(trustFor('UNVERIFIED').trustLevel).toBe('UNVERIFIED');
    expect(trustFor('APPROVED').trustLevel).toBe('VERIFIED');
  });
});

describe('report status machine', () => {
  it('allows OPEN → UNDER_REVIEW → RESOLVED', () => {
    expect(canTransition('OPEN', 'UNDER_REVIEW')).toBe(true);
    expect(canTransition('UNDER_REVIEW', 'RESOLVED')).toBe(true);
  });
  it('forbids reopening or skipping steps', () => {
    expect(canTransition('RESOLVED', 'OPEN')).toBe(false);
    expect(canTransition('OPEN', 'RESOLVED')).toBe(false);
    expect(canTransition('DISMISSED', 'UNDER_REVIEW')).toBe(false);
  });
});

describe('permissions', () => {
  it('passengers have no admin permissions', () => {
    expect(permissionsFor(['PASSENGER', 'DRIVER']).size).toBe(0);
  });
  it('only SUPER_ADMIN can manage admins', () => {
    expect(permissionsFor(['ADMIN']).has('admins:manage')).toBe(false);
    expect(permissionsFor(['SUPER_ADMIN']).has('admins:manage')).toBe(true);
  });
});

describe('discovery radius', () => {
  it('uses default and caps at the maximum', () => {
    expect(clampRadius(undefined)).toBe(3);
    expect(clampRadius(500)).toBe(20);
  });
});

describe('KYC file security', () => {
  it('encrypts and decrypts back to the same bytes', () => {
    const key = 'b'.repeat(64);
    const plain = Buffer.from('national id scan');
    const enc = encryptBuffer(plain, key);
    expect(enc.includes(plain)).toBe(false);
    expect(decryptBuffer(enc, key).equals(plain)).toBe(true);
  });
  it('detects tampering', () => {
    const key = 'b'.repeat(64);
    const enc = encryptBuffer(Buffer.from('data'), key);
    enc[enc.length - 1] ^= 0xff;
    expect(() => decryptBuffer(enc, key)).toThrow();
  });
  it('recognises real file types by their first bytes', () => {
    expect(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(sniffMime(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(sniffMime(Buffer.from('MZ fake exe'))).toBeNull();
  });
});
