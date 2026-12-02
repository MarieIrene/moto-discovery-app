/**
 * DEMO DATA — `npm run db:seed`
 *
 * Creates admins, passengers and drivers around central Kigali, chosen so that
 * EVERY discovery rule can be demonstrated live:
 *
 *   Driver               | Status                         | Shows in "nearby"?
 *   ---------------------|--------------------------------|-------------------
 *   Eric Mugisha         | APPROVED, online, fresh GPS    | ✅ verified
 *   Aline Uwase          | APPROVED, online, fresh GPS    | ✅ verified
 *   Patrick Habimana     | UNVERIFIED, online, fresh GPS  | ✅ LOW TRUST badge
 *   Diane Mukamana       | PENDING, online, fresh GPS     | ✅ PENDING badge (+ KYC to review)
 *   Claude Niyonzima     | APPROVED, online, SUSPENDED    | ❌ suspended
 *   Jean-Paul Kayitare   | APPROVED, OFFLINE              | ❌ offline
 *   Olivier Ndayisaba    | APPROVED, online, GPS 30 min   | ❌ stale location
 *   Grace Ingabire       | APPROVED, location sharing OFF | ❌ not sharing
 *   Samuel Rugamba       | APPROVED, online, Musanze      | ❌ outside radius
 *
 * All demo accounts use password:  Password123     (OTP in dev: 123456)
 */
import { PrismaClient, type ReportReason, type VerificationStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import 'dotenv/config';

const prisma = new PrismaClient();
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

// Kigali city centre (around the KCC / Kigali Heights area)
const KIGALI = { lat: -1.9536, lng: 30.0927 };

interface DemoDriver {
  name: string;
  phone: string;
  area: string;
  status: VerificationStatus;
  online: boolean;
  sharing: boolean;
  suspended?: boolean;
  offset: [number, number]; // degrees from Kigali centre
  gpsMinutesAgo: number;
  plate: string;
  bike: [string, string, string];
}

const drivers: DemoDriver[] = [
  { name: 'Eric Mugisha', phone: '+250700000101', area: 'Kimihurura', status: 'APPROVED', online: true, sharing: true, offset: [0.004, 0.003], gpsMinutesAgo: 1, plate: 'RC 101 A', bike: ['TVS', 'HLX 125', 'Red'] },
  { name: 'Aline Uwase', phone: '+250700000102', area: 'Kacyiru', status: 'APPROVED', online: true, sharing: true, offset: [-0.008, 0.006], gpsMinutesAgo: 2, plate: 'RC 102 B', bike: ['Bajaj', 'Boxer 150', 'Blue'] },
  { name: 'Patrick Habimana', phone: '+250700000103', area: 'Remera', status: 'UNVERIFIED', online: true, sharing: true, offset: [0.002, -0.009], gpsMinutesAgo: 1, plate: 'RC 103 C', bike: ['Honda', 'CG 125', 'Black'] },
  { name: 'Diane Mukamana', phone: '+250700000104', area: 'Nyarutarama', status: 'PENDING', online: true, sharing: true, offset: [0.012, 0.01], gpsMinutesAgo: 3, plate: 'RC 104 D', bike: ['TVS', 'Star HLX', 'Green'] },
  { name: 'Claude Niyonzima', phone: '+250700000105', area: 'Nyabugogo', status: 'APPROVED', online: true, sharing: true, suspended: true, offset: [-0.003, -0.004], gpsMinutesAgo: 1, plate: 'RC 105 E', bike: ['Bajaj', 'Boxer 100', 'Red'] },
  { name: 'Jean-Paul Kayitare', phone: '+250700000106', area: 'Kicukiro', status: 'APPROVED', online: false, sharing: true, offset: [0.006, -0.002], gpsMinutesAgo: 2, plate: 'RC 106 F', bike: ['Yamaha', 'Crux', 'Silver'] },
  { name: 'Olivier Ndayisaba', phone: '+250700000107', area: 'Gikondo', status: 'APPROVED', online: true, sharing: true, offset: [-0.005, 0.008], gpsMinutesAgo: 30, plate: 'RC 107 G', bike: ['TVS', 'HLX 150', 'Blue'] },
  { name: 'Grace Ingabire', phone: '+250700000108', area: 'Kiyovu', status: 'APPROVED', online: false, sharing: false, offset: [0, 0], gpsMinutesAgo: 0, plate: 'RC 108 H', bike: ['Honda', 'Ace 110', 'White'] },
  { name: 'Samuel Rugamba', phone: '+250700000109', area: 'Musanze', status: 'APPROVED', online: true, sharing: true, offset: [0.45, -0.45], gpsMinutesAgo: 1, plate: 'RD 109 J', bike: ['Bajaj', 'Boxer 150', 'Red'] },
];

async function main() {
  console.log('🧹 Clearing old data...');
  // Children first (foreign keys)
  await prisma.$transaction([
    prisma.auditLog.deleteMany(),
    prisma.notification.deleteMany(),
    prisma.message.deleteMany(),
    prisma.conversation.deleteMany(),
    prisma.reportNote.deleteMany(),
    prisma.report.deleteMany(),
    prisma.contactHistory.deleteMany(),
    prisma.kycDocument.deleteMany(),
    prisma.kycSubmission.deleteMany(),
    prisma.motorcycle.deleteMany(),
    prisma.driver.deleteMany(),
    prisma.passengerProfile.deleteMany(),
    prisma.refreshToken.deleteMany(),
    prisma.otpCode.deleteMany(),
    prisma.user.deleteMany(),
  ]);

  const password = await bcrypt.hash('Password123', 12);
  const superPassword = await bcrypt.hash(process.env.SEED_SUPER_ADMIN_PASSWORD ?? 'SuperAdmin#2026', 12);

  console.log('👑 Admins...');
  const superAdmin = await prisma.user.create({
    data: {
      fullName: 'Super Admin',
      email: (process.env.SEED_SUPER_ADMIN_EMAIL ?? 'superadmin@motodiscovery.rw').toLowerCase(),
      emailVerified: true,
      passwordHash: superPassword,
      roles: ['SUPER_ADMIN'],
    },
  });
  await prisma.user.create({
    data: { fullName: 'Support Admin', email: 'admin@motodiscovery.rw', emailVerified: true, passwordHash: password, roles: ['ADMIN'] },
  });

  console.log('🧍 Passengers...');
  const alice = await prisma.user.create({
    data: {
      fullName: 'Alice Iradukunda',
      phone: '+250700000001',
      email: 'alice@example.com',
      phoneVerified: true,
      passwordHash: password,
      roles: ['PASSENGER'],
      passengerProfile: { create: { homeArea: 'Kimihurura', preferredRadiusKm: 3 } },
    },
  });
  await prisma.user.create({
    data: {
      fullName: 'Kevin Mutabazi',
      phone: '+250700000002',
      phoneVerified: true,
      passwordHash: password,
      roles: ['PASSENGER', 'DRIVER'], // a "Both" user
      passengerProfile: { create: {} },
      driverProfile: { create: { area: 'Kanombe' } },
    },
  });

  console.log('🏍️  Drivers...');
  const created: Record<string, string> = {};
  for (const d of drivers) {
    const user = await prisma.user.create({
      data: {
        fullName: d.name,
        phone: d.phone,
        phoneVerified: true,
        passwordHash: password,
        roles: ['DRIVER'],
        accountStatus: d.suspended ? 'SUSPENDED' : 'ACTIVE',
        suspendedReason: d.suspended ? 'Multiple safety complaints' : null,
        suspendedAt: d.suspended ? new Date() : null,
        driverProfile: {
          create: {
            area: d.area,
            bio: `Moto driver based in ${d.area}.`,
            verificationStatus: d.status,
            verifiedAt: d.status === 'APPROVED' ? minutesAgo(60 * 24 * 30) : null,
            isOnline: d.online,
            locationSharingEnabled: d.sharing,
            latitude: d.sharing ? KIGALI.lat + d.offset[0] : null,
            longitude: d.sharing ? KIGALI.lng + d.offset[1] : null,
            lastLocationAt: d.sharing ? minutesAgo(d.gpsMinutesAgo) : null,
            motorcycle: { create: { plateNumber: d.plate, make: d.bike[0], model: d.bike[1], color: d.bike[2], year: 2021 } },
          },
        },
      },
      include: { driverProfile: true },
    });
    created[d.name] = user.driverProfile!.id;
  }

  // Diane has a pending KYC submission (metadata only — no real files in the seed)
  await prisma.kycSubmission.create({
    data: {
      driverId: created['Diane Mukamana'],
      documents: {
        create: [
          { type: 'NATIONAL_ID', storageKey: 'seed-national-id.bin', originalName: 'id.jpg', mimeType: 'image/jpeg', sizeBytes: 0, sha256: 'seed' },
          { type: 'DRIVING_LICENSE', storageKey: 'seed-license.bin', originalName: 'license.jpg', mimeType: 'image/jpeg', sizeBytes: 0, sha256: 'seed' },
          { type: 'SELFIE', storageKey: 'seed-selfie.bin', originalName: 'selfie.jpg', mimeType: 'image/jpeg', sizeBytes: 0, sha256: 'seed' },
        ],
      },
    },
  });

  console.log('📞 Contacts, reports, chat...');
  await prisma.contactHistory.createMany({
    data: [
      { passengerId: alice.id, driverId: created['Eric Mugisha'], type: 'CALL', createdAt: minutesAgo(120) },
      { passengerId: alice.id, driverId: created['Aline Uwase'], type: 'CALL', createdAt: minutesAgo(60 * 26) },
    ],
  });

  const reports: { driver: string; reason: ReportReason; description: string }[] = [
    { driver: 'Patrick Habimana', reason: 'OVERCHARGING', description: 'Asked for 3000 RWF for a 1 km trip.' },
    { driver: 'Claude Niyonzima', reason: 'UNSAFE_DRIVING', description: 'Drove very fast and without a helmet for the passenger.' },
  ];
  for (const r of reports) {
    await prisma.report.create({ data: { reporterId: alice.id, driverId: created[r.driver], reason: r.reason, description: r.description } });
  }

  const ericUser = await prisma.driver.findUniqueOrThrow({ where: { id: created['Eric Mugisha'] } });
  const conv = await prisma.conversation.create({
    data: { passengerId: alice.id, driverUserId: ericUser.userId, lastMessageAt: minutesAgo(5) },
  });
  await prisma.message.createMany({
    data: [
      { conversationId: conv.id, senderId: alice.id, body: 'Hello, are you near Kimihurura?', createdAt: minutesAgo(7), deliveredAt: minutesAgo(7), readAt: minutesAgo(6) },
      { conversationId: conv.id, senderId: ericUser.userId, body: 'Yes, I can be there in 3 minutes.', createdAt: minutesAgo(5), deliveredAt: minutesAgo(5) },
    ],
  });

  await prisma.auditLog.create({
    data: { actorId: superAdmin.id, action: 'USER_SUSPENDED', targetType: 'User', targetId: (await prisma.driver.findUniqueOrThrow({ where: { id: created['Claude Niyonzima'] } })).userId, reason: 'Multiple safety complaints (seed)' },
  });

  console.log('\n✅ Seed complete');
  console.log('   Super admin : superadmin@motodiscovery.rw / SuperAdmin#2026');
  console.log('   Admin       : admin@motodiscovery.rw / Password123');
  console.log('   Passenger   : +250700000001 (Alice) / Password123');
  console.log('   Driver      : +250700000101 (Eric)  / Password123');
  console.log(`   Search point: lat=${KIGALI.lat} lng=${KIGALI.lng}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
