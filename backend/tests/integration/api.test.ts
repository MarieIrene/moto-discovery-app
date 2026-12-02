/**
 * END-TO-END API TEST against a real PostgreSQL database.
 *
 * Setup once:
 *   createdb moto_discovery_test   (or use docker)
 *   TEST_DATABASE_URL=postgresql://moto:moto@localhost:5432/moto_discovery_test npx prisma migrate deploy
 * Run:
 *   npm test
 *
 * It walks through the main journey: register → OTP → become driver →
 * go online → passenger discovers → chat → report → admin suspends →
 * driver disappears from discovery. Also covers guest browsing, passenger
 * live location and the forgot/change password flows.
 */
import request from 'supertest';
import { createApp } from '../../src/app';
import { prisma } from '../../src/lib/prisma';
import bcrypt from 'bcryptjs';

const app = createApp();
const api = () => request(app);
const KIGALI = { lat: -1.9536, lng: 30.0927 };

let dbReady = true;

beforeAll(async () => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    // clean slate
    await prisma.$executeRawUnsafe(
      'TRUNCATE "audit_logs","notifications","messages","conversations","report_notes","reports","contact_history","kyc_documents","kyc_submissions","motorcycles","drivers","passenger_profiles","refresh_tokens","otp_codes","users" CASCADE',
    );
    await prisma.user.create({
      data: {
        fullName: 'Test Admin',
        email: 'admin@test.rw',
        emailVerified: true,
        passwordHash: await bcrypt.hash('AdminPass123', 4),
        roles: ['ADMIN'],
      },
    });
  } catch (e) {
    dbReady = false;
    console.warn('⚠️  Test database not reachable — integration tests skipped.', String(e)); // eslint-disable-line no-console
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function registerAndVerify(phone: string, fullName: string, accountType: 'PASSENGER' | 'DRIVER') {
  const reg = await api().post('/api/v1/auth/register').send({ fullName, phone, password: 'Secret123', accountType });
  expect(reg.status).toBe(201);
  const ver = await api()
    .post('/api/v1/auth/otp/verify')
    .send({ identifier: phone, purpose: 'VERIFY_CONTACT', code: '123456' });
  expect(ver.status).toBe(200);
  return ver.body.data.tokens.accessToken as string;
}

const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('Moto Discovery API — main journey', () => {
  let passengerToken = '';
  let driverToken = '';
  let adminToken = '';
  let driverId = '';
  let driverUserId = '';

  it('health check works', async () => {
    if (!dbReady) return;
    const res = await api().get('/health');
    expect(res.status).toBe(200);
  });

  it('rejects requests without a token', async () => {
    const res = await api().get('/api/v1/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('validates input', async () => {
    const res = await api().post('/api/v1/auth/register').send({ fullName: 'X', phone: '123' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('registers a passenger and a driver with OTP', async () => {
    if (!dbReady) return;
    passengerToken = await registerAndVerify('0788000001', 'Pass Enger', 'PASSENGER');
    driverToken = await registerAndVerify('0788000002', 'Dri Ver', 'DRIVER');
    const wrong = await api().post('/api/v1/auth/otp/verify').send({ identifier: '0788000001', purpose: 'LOGIN', code: '000000' });
    expect(wrong.status).toBe(400);
  });

  it('driver adds motorcycle, goes online and shares location', async () => {
    if (!dbReady) return;
    const reg = await api()
      .post('/api/v1/drivers/me')
      .set(auth(driverToken))
      .send({ area: 'Kimihurura', motorcycle: { plateNumber: 'rc999z', make: 'TVS', model: 'HLX', color: 'Red' } });
    expect(reg.status).toBe(201);
    expect(reg.body.data.motorcycle.plateNumber).toBe('RC 999 Z');
    driverId = reg.body.data.id;

    const online = await api().patch('/api/v1/drivers/me/availability').set(auth(driverToken)).send({ isOnline: true });
    expect(online.status).toBe(200);

    const loc = await api()
      .put('/api/v1/drivers/me/location')
      .set(auth(driverToken))
      .send({ latitude: KIGALI.lat + 0.003, longitude: KIGALI.lng + 0.002 });
    expect(loc.status).toBe(200);
  });

  it('a passenger cannot use driver endpoints (role check)', async () => {
    if (!dbReady) return;
    const res = await api().patch('/api/v1/drivers/me/availability').set(auth(passengerToken)).send({ isOnline: true });
    expect(res.status).toBe(403);
  });

  it('passenger discovers the UNVERIFIED driver, flagged as low trust', async () => {
    if (!dbReady) return;
    const res = await api().get('/api/v1/discovery/drivers/nearby').query(KIGALI).set(auth(passengerToken));
    expect(res.status).toBe(200);
    const found = res.body.data.find((d: { id: string }) => d.id === driverId);
    expect(found).toBeDefined();
    expect(found.trustLevel).toBe('UNVERIFIED');
    expect(found.distanceKm).toBeLessThan(1);
    expect(found.phone).toBeUndefined(); // phone never in lists
  });

  it('verifiedOnly=true hides the unverified driver', async () => {
    if (!dbReady) return;
    const res = await api()
      .get('/api/v1/discovery/drivers/nearby')
      .query({ ...KIGALI, verifiedOnly: 'true' })
      .set(auth(passengerToken));
    expect(res.body.data.find((d: { id: string }) => d.id === driverId)).toBeUndefined();
  });

  it('guests (no token) can browse drivers but cannot call them', async () => {
    if (!dbReady) return;
    const nearby = await api().get('/api/v1/discovery/drivers/nearby').query(KIGALI);
    expect(nearby.status).toBe(200);
    expect(nearby.body.data.find((d: { id: string }) => d.id === driverId)).toBeDefined();

    expect((await api().get('/api/v1/discovery/drivers')).status).toBe(200);
    expect((await api().get(`/api/v1/drivers/${driverId}`)).status).toBe(200);

    const call = await api().post('/api/v1/passengers/me/contacts').send({ driverId, type: 'CALL' });
    expect(call.status).toBe(401);

    // a BAD token is still rejected (the app should refresh it), not treated as a guest
    const bad = await api().get('/api/v1/discovery/drivers').set(auth('not-a-real-token'));
    expect(bad.status).toBe(401);
  });

  it('calling a driver records a contact and reveals the phone', async () => {
    if (!dbReady) return;
    const res = await api().post('/api/v1/passengers/me/contacts').set(auth(passengerToken)).send({ driverId, type: 'CALL' });
    expect(res.status).toBe(201);
    expect(res.body.data.driverPhone).toBe('+250788000002');
    const recent = await api().get('/api/v1/passengers/me/recent').set(auth(passengerToken));
    expect(recent.body.data[0].driver.id).toBe(driverId);
  });

  it('messaging: only participants can read a conversation', async () => {
    if (!dbReady) return;
    const conv = await api().post('/api/v1/conversations').set(auth(passengerToken)).send({ driverId });
    expect(conv.status).toBe(201);
    const convId = conv.body.data.id;
    driverUserId = conv.body.data.driverUserId;

    const sent = await api().post(`/api/v1/conversations/${convId}/messages`).set(auth(passengerToken)).send({ body: 'Hello!' });
    expect(sent.status).toBe(201);

    // driver sees it as unread
    const inbox = await api().get('/api/v1/conversations').set(auth(driverToken));
    expect(inbox.body.data[0].unreadCount).toBe(1);

    // an outsider gets 404
    const outsider = await registerAndVerify('0788000003', 'Out Sider', 'PASSENGER');
    const spy = await api().get(`/api/v1/conversations/${convId}/messages`).set(auth(outsider));
    expect(spy.status).toBe(404);

    // driver reads → read receipt
    const read = await api().post(`/api/v1/conversations/${convId}/read`).set(auth(driverToken));
    expect(read.body.data.markedRead).toBe(1);
  });

  it('passenger live location is shared only with drivers they contacted', async () => {
    if (!dbReady) return;
    const pickup = { latitude: KIGALI.lat, longitude: KIGALI.lng };

    const sent = await api().put('/api/v1/passengers/me/location').set(auth(passengerToken)).send(pickup);
    expect(sent.status).toBe(200);
    expect(sent.body.data.sharedWithDrivers).toBe(1); // the driver they called + messaged

    const mine = await api().get('/api/v1/drivers/me/passengers').set(auth(driverToken));
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0].fullName).toBe('Pass Enger');
    expect(mine.body.data[0].location.latitude).toBeCloseTo(KIGALI.lat);

    // a passenger can't read the driver-side list
    expect((await api().get('/api/v1/drivers/me/passengers').set(auth(passengerToken))).status).toBe(403);

    // switching sharing off erases the position and refuses new updates
    const off = await api().patch('/api/v1/passengers/me/location-sharing').set(auth(passengerToken)).send({ enabled: false });
    expect(off.body.data.shareLiveLocation).toBe(false);
    const after = await api().get('/api/v1/drivers/me/passengers').set(auth(driverToken));
    expect(after.body.data[0].location).toBeNull();
    const refused = await api().put('/api/v1/passengers/me/location').set(auth(passengerToken)).send(pickup);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('LOCATION_SHARING_OFF');

    await api().patch('/api/v1/passengers/me/location-sharing').set(auth(passengerToken)).send({ enabled: true });
  });

  it('passenger reports the driver; duplicates are refused', async () => {
    if (!dbReady) return;
    const body = { driverId, reason: 'OVERCHARGING', description: 'Charged twice the normal price.' };
    expect((await api().post('/api/v1/reports').set(auth(passengerToken)).send(body)).status).toBe(201);
    expect((await api().post('/api/v1/reports').set(auth(passengerToken)).send(body)).status).toBe(409);
  });

  it('non-admins cannot reach admin endpoints', async () => {
    if (!dbReady) return;
    const res = await api().get('/api/v1/admin/dashboard').set(auth(passengerToken));
    expect(res.status).toBe(403);
  });

  it('admin suspends the driver → driver disappears and is locked out; action is audited', async () => {
    if (!dbReady) return;
    const login = await api().post('/api/v1/auth/login').send({ identifier: 'admin@test.rw', password: 'AdminPass123' });
    expect(login.status).toBe(200);
    adminToken = login.body.data.tokens.accessToken;

    const noReason = await api().post(`/api/v1/admin/users/${driverUserId}/suspend`).set(auth(adminToken)).send({});
    expect(noReason.status).toBe(400);

    const susp = await api()
      .post(`/api/v1/admin/users/${driverUserId}/suspend`)
      .set(auth(adminToken))
      .send({ reason: 'Overcharging confirmed' });
    expect(susp.status).toBe(200);

    const nearby = await api().get('/api/v1/discovery/drivers/nearby').query(KIGALI).set(auth(passengerToken));
    expect(nearby.body.data.find((d: { id: string }) => d.id === driverId)).toBeUndefined();

    const driverMe = await api().get('/api/v1/auth/me').set(auth(driverToken));
    expect(driverMe.status).toBe(403);
    expect(driverMe.body.error.code).toBe('ACCOUNT_SUSPENDED');

    const logs = await api().get('/api/v1/admin/audit-logs').query({ action: 'USER_SUSPENDED' }).set(auth(adminToken));
    expect(logs.body.data[0].targetId).toBe(driverUserId);

    const dash = await api().get('/api/v1/admin/dashboard').set(auth(adminToken));
    expect(dash.body.data.suspendedAccounts).toBe(1);
  });

  it('refresh tokens rotate and cannot be reused', async () => {
    if (!dbReady) return;
    const login = await api().post('/api/v1/auth/login').send({ identifier: 'admin@test.rw', password: 'AdminPass123' });
    const first = login.body.data.tokens.refreshToken;
    const r1 = await api().post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(r1.status).toBe(200);
    const reuse = await api().post('/api/v1/auth/refresh').send({ refreshToken: first });
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('REFRESH_REUSED');
    // reuse killed the whole family, including the new token
    const r2 = await api().post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken });
    expect(r2.status).toBe(401);
  });

  it('forgot password: reset code + new password, old sessions are signed out', async () => {
    if (!dbReady) return;
    const login = await api().post('/api/v1/auth/login').send({ identifier: '0788000001', password: 'Secret123' });
    expect(login.status).toBe(200);
    const oldRefresh = login.body.data.tokens.refreshToken;

    // unknown accounts get the same neutral answer (no account enumeration)
    const unknown = await api().post('/api/v1/auth/password/forgot').send({ identifier: '0788999999' });
    expect(unknown.status).toBe(200);

    expect((await api().post('/api/v1/auth/password/forgot').send({ identifier: '0788000001' })).status).toBe(200);

    const weak = await api()
      .post('/api/v1/auth/password/reset')
      .send({ identifier: '0788000001', code: '123456', newPassword: 'short' });
    expect(weak.status).toBe(400);

    const reset = await api()
      .post('/api/v1/auth/password/reset')
      .send({ identifier: '0788000001', code: '123456', newPassword: 'BrandNew123' });
    expect(reset.status).toBe(200);
    expect(reset.body.data.tokens.accessToken).toBeDefined();

    // the code works only once
    const again = await api()
      .post('/api/v1/auth/password/reset')
      .send({ identifier: '0788000001', code: '123456', newPassword: 'BrandNew123' });
    expect(again.status).toBe(400);

    expect((await api().post('/api/v1/auth/login').send({ identifier: '0788000001', password: 'Secret123' })).status).toBe(401);
    expect((await api().post('/api/v1/auth/login').send({ identifier: '0788000001', password: 'BrandNew123' })).status).toBe(200);
    expect((await api().post('/api/v1/auth/refresh').send({ refreshToken: oldRefresh })).status).toBe(401);
  });

  it('change password requires the current password', async () => {
    if (!dbReady) return;
    const login = await api().post('/api/v1/auth/login').send({ identifier: '0788000001', password: 'BrandNew123' });
    const token = login.body.data.tokens.accessToken;

    const wrong = await api()
      .post('/api/v1/auth/password/change')
      .set(auth(token))
      .send({ currentPassword: 'nope', newPassword: 'Changed123' });
    expect(wrong.status).toBe(401);

    const ok = await api()
      .post('/api/v1/auth/password/change')
      .set(auth(token))
      .send({ currentPassword: 'BrandNew123', newPassword: 'Changed123' });
    expect(ok.status).toBe(200);
    expect((await api().post('/api/v1/auth/login').send({ identifier: '0788000001', password: 'Changed123' })).status).toBe(200);
  });
});
