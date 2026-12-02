/**
 * DRIVER-SIDE LOGIC: profile, motorcycle, availability, location, KYC.
 */
import type { z } from 'zod';
import type { KycDocumentType } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { deleteKycFile, storeKycFile } from '../../services/kycStorage';
import type {
  locationSchema,
  motorcycleSchema,
  registerDriverSchema,
  updateDriverSchema,
} from './drivers.schemas';
import { REQUIRED_KYC } from './drivers.schemas';
import { isAvailable, trustFor } from './driver.presenter';

const fullInclude = { motorcycle: true, user: { select: { fullName: true, accountStatus: true, phone: true } } } as const;

export async function getMyDriver(userId: string) {
  const driver = await prisma.driver.findUnique({ where: { userId }, include: fullInclude });
  if (!driver) throw new AppError(404, 'NOT_A_DRIVER', 'You have not registered as a driver yet');
  return driver;
}

/** Shape returned to the driver about THEMSELF (more detail than the public view). */
export function presentOwnDriver(d: Awaited<ReturnType<typeof getMyDriver>>) {
  return {
    id: d.id,
    fullName: d.user.fullName,
    bio: d.bio,
    area: d.area,
    verificationStatus: d.verificationStatus,
    verificationNote: d.verificationNote,
    ...trustFor(d.verificationStatus),
    isOnline: d.isOnline,
    locationSharingEnabled: d.locationSharingEnabled,
    lastLocation: d.latitude !== null ? { latitude: d.latitude, longitude: d.longitude, updatedAt: d.lastLocationAt } : null,
    // Tells the driver whether passengers can currently see them
    visibleToPassengers: isAvailable(d, d.user.accountStatus === 'ACTIVE'),
    motorcycle: d.motorcycle,
  };
}

/** Create (or complete) my driver profile together with my motorcycle. */
export async function registerDriver(userId: string, input: z.infer<typeof registerDriverSchema>) {
  await prisma.$transaction(async (tx) => {
    const driver = await tx.driver.upsert({
      where: { userId },
      create: { userId, bio: input.bio, area: input.area },
      update: { bio: input.bio, area: input.area },
    });
    await tx.motorcycle.upsert({
      where: { driverId: driver.id },
      create: { driverId: driver.id, ...input.motorcycle },
      update: input.motorcycle,
    });
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.roles.includes('DRIVER')) {
      await tx.user.update({ where: { id: userId }, data: { roles: { push: 'DRIVER' } } });
    }
  });
  return getMyDriver(userId);
}

export async function updateDriver(userId: string, input: z.infer<typeof updateDriverSchema>) {
  const d = await getMyDriver(userId);
  await prisma.driver.update({ where: { id: d.id }, data: input });
  return getMyDriver(userId);
}

export async function upsertMotorcycle(userId: string, input: z.infer<typeof motorcycleSchema>) {
  const d = await getMyDriver(userId);
  await prisma.motorcycle.upsert({
    where: { driverId: d.id },
    create: { driverId: d.id, ...input },
    update: input,
  });
  return getMyDriver(userId);
}

/**
 * Go online / offline.
 * Rules (enforced HERE, not in the app):
 *  - a REJECTED driver must resubmit documents before going online
 *  - you need a motorcycle on file
 *  - location sharing must be ON (otherwise nobody could find you)
 * Unverified drivers CAN go online — they are shown with a low-trust badge.
 */
export async function setAvailability(userId: string, isOnline: boolean) {
  const d = await getMyDriver(userId);
  if (isOnline) {
    if (d.verificationStatus === 'REJECTED') {
      throw new AppError(403, 'VERIFICATION_REJECTED', 'Your verification was rejected. Please resubmit your documents.');
    }
    if (!d.motorcycle) throw new AppError(400, 'MOTORCYCLE_REQUIRED', 'Add your motorcycle details first');
    if (!d.locationSharingEnabled) {
      throw new AppError(400, 'LOCATION_SHARING_OFF', 'Turn on location sharing to go online');
    }
  }
  await prisma.driver.update({ where: { id: d.id }, data: { isOnline } });
  return getMyDriver(userId);
}

/** GPS update from the driver's phone (also possible over WebSocket). */
export async function updateLocation(userId: string, loc: z.infer<typeof locationSchema>) {
  const d = await prisma.driver.findUnique({ where: { userId }, select: { id: true, locationSharingEnabled: true } });
  if (!d) throw new AppError(404, 'NOT_A_DRIVER', 'You have not registered as a driver yet');
  if (!d.locationSharingEnabled) {
    // Privacy rule: if the driver turned sharing off we refuse to store positions.
    throw new AppError(403, 'LOCATION_SHARING_OFF', 'Location sharing is turned off');
  }
  const updated = await prisma.driver.update({
    where: { id: d.id },
    data: { latitude: loc.latitude, longitude: loc.longitude, lastLocationAt: new Date() },
    select: { latitude: true, longitude: true, lastLocationAt: true, isOnline: true },
  });
  return updated;
}

/** Turning sharing OFF wipes the stored position and takes the driver offline. */
export async function setLocationSharing(userId: string, enabled: boolean) {
  const d = await getMyDriver(userId);
  await prisma.driver.update({
    where: { id: d.id },
    data: enabled
      ? { locationSharingEnabled: true }
      : { locationSharingEnabled: false, isOnline: false, latitude: null, longitude: null, lastLocationAt: null },
  });
  return getMyDriver(userId);
}

// ------------------------------------------------------------------- KYC ---

type UploadedFiles = Partial<Record<KycDocumentType, { buffer: Buffer; originalname: string }[]>>;

export async function submitKyc(userId: string, files: UploadedFiles) {
  const d = await getMyDriver(userId);
  if (d.verificationStatus === 'PENDING') throw AppError.conflict('You already have a submission waiting for review');
  if (d.verificationStatus === 'APPROVED') throw AppError.conflict('You are already verified');

  const missing = REQUIRED_KYC.filter((t) => !files[t]?.length);
  if (missing.length) throw AppError.badRequest(`Missing required documents: ${missing.join(', ')}`);

  // 1) encrypt & store files on disk
  const stored: { type: KycDocumentType; originalName: string; storageKey: string; mimeType: string; sha256: string; sizeBytes: number }[] = [];
  try {
    for (const [type, list] of Object.entries(files) as [KycDocumentType, { buffer: Buffer; originalname: string }[]][]) {
      const file = list[0];
      const meta = await storeKycFile(file.buffer);
      stored.push({ type, originalName: file.originalname.slice(0, 120), ...meta });
    }

    // 2) save metadata + change status in ONE transaction
    const submission = await prisma.$transaction(async (tx) => {
      const s = await tx.kycSubmission.create({
        data: { driverId: d.id, documents: { create: stored } },
        include: { documents: { select: { id: true, type: true, mimeType: true, sizeBytes: true, createdAt: true } } },
      });
      await tx.driver.update({
        where: { id: d.id },
        data: { verificationStatus: 'PENDING', verificationNote: null },
      });
      return s;
    });
    return submission;
  } catch (err) {
    // If anything failed, remove files we already wrote (no orphans on disk)
    await Promise.all(stored.map((s) => deleteKycFile(s.storageKey)));
    throw err;
  }
}

export async function listMyKyc(userId: string) {
  const d = await getMyDriver(userId);
  return prisma.kycSubmission.findMany({
    where: { driverId: d.id },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      status: true,
      reviewNote: true,
      reviewedAt: true,
      createdAt: true,
      documents: { select: { id: true, type: true, mimeType: true, sizeBytes: true, createdAt: true } },
    },
  });
}

/** Driver "Activity" tab: who contacted me recently. */
export async function myContacts(userId: string, take: number) {
  const d = await getMyDriver(userId);
  const rows = await prisma.contactHistory.findMany({
    where: { driverId: d.id },
    orderBy: { createdAt: 'desc' },
    take,
    include: { passenger: { select: { id: true, fullName: true } } },
  });
  return rows.map((r) => ({ id: r.id, type: r.type, at: r.createdAt, passenger: r.passenger }));
}
