/**
 * Seeded GPS positions become "stale" after LOCATION_STALE_MINUTES (5 min),
 * and then — correctly! — drivers disappear from discovery.
 * Run this right before a demo to make the seeded online drivers fresh again:
 *
 *   npm run demo:locations
 *
 * (Olivier stays stale on purpose, to demonstrate the stale-location rule.)
 */
import 'dotenv/config'; // load DATABASE_URL from .env (tsx does not do this by itself)
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const { count } = await prisma.driver.updateMany({
    where: { isOnline: true, locationSharingEnabled: true, user: { fullName: { not: 'Olivier Ndayisaba' } } },
    data: { lastLocationAt: new Date() },
  });
  await prisma.driver.updateMany({
    where: { user: { fullName: 'Olivier Ndayisaba' } },
    data: { lastLocationAt: new Date(Date.now() - 30 * 60_000) },
  });
  console.log(`📍 Refreshed GPS timestamp for ${count} online drivers`);
}

main().finally(() => prisma.$disconnect());
