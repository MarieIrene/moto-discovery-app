/**
 * NEARBY-DRIVER DISCOVERY — the heart of the app.
 *
 * Given the passenger's GPS position and a radius, return available drivers
 * sorted from nearest to farthest.
 *
 * HOW (two steps, both inside PostgreSQL):
 *  1. Bounding box: keep only drivers whose lat/lng is inside a square around
 *     the passenger. This uses the (latitude, longitude) index → very fast.
 *  2. Haversine: compute the exact distance for those drivers, keep the ones
 *     inside the circle, ORDER BY distance.
 *
 * BUSINESS RULES applied in the WHERE clause (the app cannot bypass them):
 *  - account must be ACTIVE          → suspended drivers never appear
 *  - isOnline = true                  → offline drivers never appear
 *  - locationSharingEnabled = true    → driver controls visibility
 *  - lastLocationAt newer than N min  → stale positions never appear
 *  - unverified drivers DO appear, but flagged with a low trust level
 */
import { Prisma, type VerificationStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { boundingBox, EARTH_RADIUS_KM } from '../../lib/geo';
import { maskPhone } from '../../lib/phone';
import { paginated, toSkipTake, type Pagination } from '../../lib/pagination';
import { isAvailable, presentPublicDriver, trustFor } from '../drivers/driver.presenter';

export interface NearbyQuery {
  lat: number;
  lng: number;
  radiusKm?: number;
  verifiedOnly?: boolean;
  search?: string;
  limit?: number;
  excludeUserId?: string;
}

interface NearbyRow {
  id: string;
  fullName: string;
  area: string | null;
  verificationStatus: VerificationStatus;
  latitude: number;
  longitude: number;
  lastLocationAt: Date;
  plateNumber: string | null;
  make: string | null;
  model: string | null;
  color: string | null;
  distanceKm: number;
}

export function clampRadius(radiusKm?: number) {
  const r = radiusKm ?? env.DISCOVERY_DEFAULT_RADIUS_KM;
  return Math.min(Math.max(r, 0.1), env.DISCOVERY_MAX_RADIUS_KM);
}

export async function findNearbyDrivers(q: NearbyQuery) {
  const radiusKm = clampRadius(q.radiusKm);
  const box = boundingBox(q.lat, q.lng, radiusKm);
  const staleCutoff = new Date(Date.now() - env.LOCATION_STALE_MINUTES * 60_000);
  const limit = Math.min(q.limit ?? 50, 100);

  // Optional filters, added only when requested. Prisma.sql escapes every
  // ${value} as a query PARAMETER → SQL injection is impossible.
  const verifiedFilter = q.verifiedOnly ? Prisma.sql`AND d."verificationStatus" = 'APPROVED'` : Prisma.empty;
  const selfFilter = q.excludeUserId ? Prisma.sql`AND d."userId" <> ${q.excludeUserId}::uuid` : Prisma.empty;
  const searchFilter = q.search
    ? Prisma.sql`AND (u."fullName" ILIKE ${'%' + q.search + '%'}
                  OR d."area" ILIKE ${'%' + q.search + '%'}
                  OR m."plateNumber" ILIKE ${'%' + q.search + '%'})`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<NearbyRow[]>`
    SELECT * FROM (
      SELECT d."id", u."fullName", d."area", d."verificationStatus",
             d."latitude", d."longitude", d."lastLocationAt",
             m."plateNumber", m."make", m."model", m."color",
             2 * ${EARTH_RADIUS_KM} * ASIN(LEAST(1, SQRT(
                 POWER(SIN(RADIANS(d."latitude" - ${q.lat}) / 2), 2) +
                 COS(RADIANS(${q.lat})) * COS(RADIANS(d."latitude")) *
                 POWER(SIN(RADIANS(d."longitude" - ${q.lng}) / 2), 2)
             ))) AS "distanceKm"
      FROM "drivers" d
      JOIN "users" u ON u."id" = d."userId"
      LEFT JOIN "motorcycles" m ON m."driverId" = d."id"
      WHERE u."accountStatus" = 'ACTIVE'
        AND d."isOnline" = true
        AND d."locationSharingEnabled" = true
        -- Prisma stores DateTime as UTC in a column WITHOUT time zone. Convert the
        -- cutoff to UTC explicitly, or a server set to e.g. Africa/Kigali (UTC+2)
        -- would see every position as 2 hours old and find no drivers.
        AND d."lastLocationAt" >= (${staleCutoff}::timestamptz AT TIME ZONE 'UTC')
        AND d."latitude"  BETWEEN ${box.minLat} AND ${box.maxLat}
        AND d."longitude" BETWEEN ${box.minLng} AND ${box.maxLng}
        ${verifiedFilter}
        ${selfFilter}
        ${searchFilter}
    ) AS candidates
    WHERE "distanceKm" <= ${radiusKm}
    ORDER BY "distanceKm" ASC, "lastLocationAt" DESC
    LIMIT ${limit}
  `;

  return {
    data: rows.map((r) => ({
      id: r.id,
      fullName: r.fullName,
      area: r.area,
      verificationStatus: r.verificationStatus,
      ...trustFor(r.verificationStatus),
      isAvailable: true,
      distanceKm: Math.round(Number(r.distanceKm) * 100) / 100,
      etaMinutes: Math.max(1, Math.round((Number(r.distanceKm) / 25) * 60)), // ~25 km/h city speed
      location: { latitude: r.latitude, longitude: r.longitude, updatedAt: r.lastLocationAt },
      motorcycle: r.plateNumber
        ? { plateNumber: r.plateNumber, make: r.make, model: r.model, color: r.color }
        : null,
    })),
    meta: { radiusKm, count: rows.length, staleAfterMinutes: env.LOCATION_STALE_MINUTES },
  };
}

/**
 * "All" tab: browse every non-suspended driver (no location needed),
 * each flagged available/unavailable. Paginated.
 */
export async function browseDrivers(page: Pagination, search?: string, excludeUserId?: string) {
  const where: Prisma.DriverWhereInput = {
    user: { accountStatus: 'ACTIVE' },
    motorcycle: { isNot: null },
    ...(excludeUserId ? { userId: { not: excludeUserId } } : {}),
    ...(search
      ? {
          OR: [
            { user: { fullName: { contains: search, mode: 'insensitive' } } },
            { area: { contains: search, mode: 'insensitive' } },
            { motorcycle: { plateNumber: { contains: search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.driver.findMany({
      where,
      include: { motorcycle: true, user: { select: { fullName: true, accountStatus: true, phone: true } } },
      orderBy: [{ isOnline: 'desc' }, { lastLocationAt: 'desc' }],
      ...toSkipTake(page),
    }),
    prisma.driver.count({ where }),
  ]);
  const now = new Date();
  return paginated(
    items.map((d) => ({
      ...presentPublicDriver(d),
      isAvailable: isAvailable(d, true, now),
      maskedPhone: maskPhone(d.user.phone),
    })),
    total,
    page,
  );
}
