/**
 * PASSENGER LIVE LOCATION ("pickup point").
 *
 * After a passenger calls or messages a driver, that driver can see where the
 * passenger is waiting, so they can find them. Privacy rules (enforced HERE):
 *
 *  - shared ONLY with drivers the passenger contacted (call or message) within
 *    PASSENGER_SHARE_WINDOW_MINUTES (default 2 hours) — never with everyone
 *  - the passenger can switch sharing off; that erases the stored position and
 *    further updates are refused
 *  - a position older than PASSENGER_LOCATION_STALE_MINUTES is not "live" and
 *    is not shown
 *  - suspended passengers / drivers take no part
 *
 * Used by BOTH the REST routes and the WebSocket (`passenger:location`).
 */
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { isLocationFresh } from '../../lib/geo';
import { emitToUser } from '../../realtime/emitter';

const shareSince = (now = new Date()) => new Date(now.getTime() - env.PASSENGER_SHARE_WINDOW_MINUTES * 60_000);

export interface PassengerLocationInput {
  latitude: number;
  longitude: number;
}

/** User ids of the drivers this passenger called or messaged within the share window. */
export async function driversToShareWith(passengerUserId: string, now = new Date()): Promise<string[]> {
  const since = shareSince(now);
  const [contacts, messages] = await prisma.$transaction([
    prisma.contactHistory.findMany({
      where: { passengerId: passengerUserId, createdAt: { gte: since }, driver: { user: { accountStatus: 'ACTIVE' } } },
      select: { driver: { select: { userId: true } } },
    }),
    prisma.message.findMany({
      where: {
        senderId: passengerUserId,
        createdAt: { gte: since },
        conversation: { passengerId: passengerUserId, driverUser: { accountStatus: 'ACTIVE' } },
      },
      select: { conversation: { select: { driverUserId: true } } },
    }),
  ]);
  return [...new Set([...contacts.map((c) => c.driver.userId), ...messages.map((m) => m.conversation.driverUserId)])];
}

async function requirePassenger(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, fullName: true, roles: true } });
  if (!user || !user.roles.includes('PASSENGER')) {
    throw AppError.forbidden('This action requires role: PASSENGER');
  }
  return user;
}

/** GPS update from the passenger's phone. Pushed live to the drivers they contacted. */
export async function updatePassengerLocation(userId: string, loc: PassengerLocationInput) {
  const user = await requirePassenger(userId);
  const profile = await prisma.passengerProfile.upsert({ where: { userId }, create: { userId }, update: {} });
  if (!profile.shareLiveLocation) {
    throw new AppError(403, 'LOCATION_SHARING_OFF', 'Live location sharing is turned off');
  }

  const updated = await prisma.passengerProfile.update({
    where: { userId },
    data: { latitude: loc.latitude, longitude: loc.longitude, lastLocationAt: new Date() },
    select: { latitude: true, longitude: true, lastLocationAt: true },
  });

  const driverUserIds = await driversToShareWith(userId);
  const payload = {
    passengerId: userId,
    fullName: user.fullName,
    location: { latitude: updated.latitude, longitude: updated.longitude, updatedAt: updated.lastLocationAt },
  };
  for (const driverUserId of driverUserIds) emitToUser(driverUserId, 'passenger:location', payload);

  return { location: payload.location, sharedWithDrivers: driverUserIds.length };
}

/** Switch live sharing on/off. Turning it off erases the stored position. */
export async function setPassengerLocationSharing(userId: string, enabled: boolean) {
  await requirePassenger(userId);
  const profile = await prisma.passengerProfile.upsert({
    where: { userId },
    create: { userId, shareLiveLocation: enabled },
    update: enabled
      ? { shareLiveLocation: true }
      : { shareLiveLocation: false, latitude: null, longitude: null, lastLocationAt: null },
  });
  if (!enabled) {
    // tell drivers' maps to remove the pin right away
    for (const driverUserId of await driversToShareWith(userId)) {
      emitToUser(driverUserId, 'passenger:location:stopped', { passengerId: userId });
    }
  }
  return { shareLiveLocation: profile.shareLiveLocation };
}

/**
 * Driver side: passengers who called or messaged ME within the share window,
 * newest first, each with their live pickup point (or null if they are not
 * sharing / the position is stale).
 */
export async function passengersForDriver(driverUserId: string, now = new Date()) {
  const driver = await prisma.driver.findUnique({ where: { userId: driverUserId }, select: { id: true } });
  if (!driver) throw new AppError(404, 'NOT_A_DRIVER', 'You have not registered as a driver yet');
  const since = shareSince(now);

  const [contacts, messages] = await prisma.$transaction([
    prisma.contactHistory.findMany({
      where: { driverId: driver.id, createdAt: { gte: since } },
      select: { passengerId: true, type: true, createdAt: true },
    }),
    prisma.message.findMany({
      where: { createdAt: { gte: since }, conversation: { driverUserId } },
      select: { senderId: true, createdAt: true, conversation: { select: { passengerId: true } } },
    }),
  ]);

  // last contact per passenger (a message counts only if the PASSENGER sent it)
  const lastContact = new Map<string, Date>();
  const touch = (id: string, at: Date) => {
    const prev = lastContact.get(id);
    if (!prev || at > prev) lastContact.set(id, at);
  };
  for (const c of contacts) touch(c.passengerId, c.createdAt);
  for (const m of messages) if (m.senderId === m.conversation.passengerId) touch(m.senderId, m.createdAt);
  if (lastContact.size === 0) return [];

  const profiles = await prisma.passengerProfile.findMany({
    where: { userId: { in: [...lastContact.keys()] }, user: { accountStatus: 'ACTIVE' } },
    select: {
      userId: true,
      shareLiveLocation: true,
      latitude: true,
      longitude: true,
      lastLocationAt: true,
      user: { select: { fullName: true } },
    },
  });

  return profiles
    .map((p) => {
      const live =
        p.shareLiveLocation &&
        p.latitude !== null &&
        isLocationFresh(p.lastLocationAt, env.PASSENGER_LOCATION_STALE_MINUTES, now);
      return {
        passengerId: p.userId,
        fullName: p.user.fullName,
        lastContactAt: lastContact.get(p.userId)!,
        isSharing: p.shareLiveLocation,
        location: live ? { latitude: p.latitude, longitude: p.longitude, updatedAt: p.lastLocationAt } : null,
      };
    })
    .sort((a, b) => b.lastContactAt.getTime() - a.lastContactAt.getTime());
}
