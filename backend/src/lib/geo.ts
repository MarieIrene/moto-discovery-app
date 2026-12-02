/**
 * Geography helpers (pure functions — no database, easy to unit-test).
 *
 * We use the HAVERSINE formula: the standard way to compute the distance
 * between two GPS points on a sphere (the Earth). The same formula is used in
 * SQL inside the discovery query (see modules/discovery/discovery.service.ts).
 */
export const EARTH_RADIUS_KM = 6371;

const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

/**
 * A cheap rectangle ("bounding box") around a point. The database can use an
 * index to find rows inside a rectangle very fast; we then compute the exact
 * circle distance only for those few rows.
 */
export function boundingBox(lat: number, lng: number, radiusKm: number) {
  const latDelta = radiusKm / 111.32; // ~111 km per degree of latitude
  const lngDelta = radiusKm / (111.32 * Math.max(Math.cos(toRad(lat)), 0.01));
  return {
    minLat: lat - latDelta,
    maxLat: lat + latDelta,
    minLng: lng - lngDelta,
    maxLng: lng + lngDelta,
  };
}

/** Is a location update recent enough to count as "live"? */
export function isLocationFresh(lastLocationAt: Date | null, staleMinutes: number, now = new Date()): boolean {
  if (!lastLocationAt) return false;
  return now.getTime() - lastLocationAt.getTime() <= staleMinutes * 60_000;
}
