import { boundingBox, haversineKm, isLocationFresh } from '../../src/lib/geo';

describe('haversineKm', () => {
  it('is 0 for the same point', () => {
    expect(haversineKm(-1.95, 30.09, -1.95, 30.09)).toBe(0);
  });

  it('Kigali → Musanze is roughly 60–80 km in a straight line', () => {
    const d = haversineKm(-1.9536, 30.0927, -1.4998, 29.635);
    expect(d).toBeGreaterThan(60);
    expect(d).toBeLessThan(80);
  });

  it('one thousandth of a degree of latitude ≈ 111 m', () => {
    expect(haversineKm(0, 0, 0.001, 0)).toBeCloseTo(0.111, 2);
  });
});

describe('boundingBox', () => {
  it('contains every point that is inside the radius', () => {
    const box = boundingBox(-1.95, 30.09, 3);
    expect(box.minLat).toBeLessThan(-1.95);
    expect(box.maxLat).toBeGreaterThan(-1.95);
    // a point 2.9 km north must be inside the box
    const north = -1.95 + 2.9 / 111.32;
    expect(north).toBeLessThan(box.maxLat);
  });
});

describe('isLocationFresh', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  it('accepts a 2-minute-old position with a 5-minute window', () => {
    expect(isLocationFresh(new Date('2026-12-03T09:58:00Z'), 5, now)).toBe(true);
  });
  it('rejects a 10-minute-old position', () => {
    expect(isLocationFresh(new Date('2026-12-03T09:50:00Z'), 5, now)).toBe(false);
  });
  it('rejects null', () => {
    expect(isLocationFresh(null, 5, now)).toBe(false);
  });
});
