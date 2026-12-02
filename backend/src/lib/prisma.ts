/**
 * ONE shared database client for the whole app.
 * Prisma keeps a pool of connections to PostgreSQL behind this object.
 */
import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

export const prisma = new PrismaClient({
  log: env.isProduction ? ['error'] : ['warn', 'error'],
});
