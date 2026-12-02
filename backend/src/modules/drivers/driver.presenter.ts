/**
 * What passengers see about a driver. The TRUST LEVEL is computed here so the
 * mobile app can't "forget" to show that a driver is unverified.
 */
import type { Driver, Motorcycle, User, VerificationStatus } from '@prisma/client';
import { env } from '../../config/env';
import { isLocationFresh } from '../../lib/geo';

export type TrustLevel = 'VERIFIED' | 'PENDING_VERIFICATION' | 'UNVERIFIED';

export function trustFor(status: VerificationStatus): { trustLevel: TrustLevel; trustLabel: string } {
  switch (status) {
    case 'APPROVED':
      return { trustLevel: 'VERIFIED', trustLabel: 'Verified driver' };
    case 'PENDING':
      return { trustLevel: 'PENDING_VERIFICATION', trustLabel: 'Verification in progress — low trust' };
    default:
      return { trustLevel: 'UNVERIFIED', trustLabel: 'Unverified driver — low trust' };
  }
}

/** "Available" = online + sharing location + fresh GPS + account active. */
export function isAvailable(d: Driver, accountActive: boolean, now = new Date()) {
  return (
    accountActive &&
    d.isOnline &&
    d.locationSharingEnabled &&
    d.latitude !== null &&
    isLocationFresh(d.lastLocationAt, env.LOCATION_STALE_MINUTES, now)
  );
}

type DriverWithRelations = Driver & { user: Pick<User, 'fullName' | 'accountStatus'>; motorcycle: Motorcycle | null };

/** Public profile (no phone number, no exact coordinates unless available). */
export function presentPublicDriver(d: DriverWithRelations) {
  const available = isAvailable(d, d.user.accountStatus === 'ACTIVE');
  return {
    id: d.id,
    fullName: d.user.fullName,
    area: d.area,
    bio: d.bio,
    verificationStatus: d.verificationStatus,
    ...trustFor(d.verificationStatus),
    isAvailable: available,
    location: available ? { latitude: d.latitude, longitude: d.longitude, updatedAt: d.lastLocationAt } : null,
    motorcycle: d.motorcycle
      ? {
          plateNumber: d.motorcycle.plateNumber,
          make: d.motorcycle.make,
          model: d.motorcycle.model,
          color: d.motorcycle.color,
          year: d.motorcycle.year,
        }
      : null,
    memberSince: d.createdAt,
  };
}
