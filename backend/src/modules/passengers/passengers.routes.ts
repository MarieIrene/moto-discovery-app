/**
 * /api/v1/passengers/me/*  — passenger profile, "Recent" tab, calling a driver,
 * live pickup-point sharing.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { env } from '../../config/env';
import { isAvailable, trustFor } from '../drivers/driver.presenter';
import { locationSchema, locationSharingSchema } from '../drivers/drivers.schemas';
import { setPassengerLocationSharing, updatePassengerLocation } from './passengers.service';

export const passengersRouter = Router();
passengersRouter.use(authenticate, requireRole('PASSENGER'));

passengersRouter.get('/me', async (req, res) => {
  const me = currentUser(req);
  const profile = await prisma.passengerProfile.upsert({
    where: { userId: me.id },
    create: { userId: me.id },
    update: {},
    include: { user: { select: { fullName: true, phone: true, email: true } } },
  });
  res.json({ data: profile });
});

const updateProfileSchema = z.object({
  homeArea: z.string().trim().max(80).nullable().optional(),
  preferredRadiusKm: z.number().min(0.5).max(env.DISCOVERY_MAX_RADIUS_KM).optional(),
});

passengersRouter.patch('/me', validate({ body: updateProfileSchema }), async (req, res) => {
  const me = currentUser(req);
  const profile = await prisma.passengerProfile.upsert({
    where: { userId: me.id },
    create: { userId: me.id, ...req.body },
    update: req.body,
  });
  res.json({ data: profile });
});

/**
 * The passenger taps "Call" on a driver. We:
 *  1. check the driver exists and is not suspended
 *  2. record the contact (it shows up in "Recent" and in the driver's activity)
 *  3. return the phone number so the app can open the dialler
 * Phone numbers are NEVER in list/profile responses — only here, and every
 * reveal is logged. This makes scraping all drivers' numbers much harder.
 */
const contactSchema = z.object({ driverId: z.string().uuid(), type: z.enum(['CALL', 'MESSAGE']).default('CALL') });

passengersRouter.post('/me/contacts', validate({ body: contactSchema }), async (req, res) => {
  const me = currentUser(req);
  const { driverId, type } = req.body as z.infer<typeof contactSchema>;
  const driver = await prisma.driver.findUnique({
    where: { id: driverId },
    include: { user: { select: { id: true, phone: true, accountStatus: true } } },
  });
  if (!driver || driver.user.accountStatus === 'SUSPENDED') throw AppError.notFound('Driver');
  if (driver.userId === me.id) throw AppError.badRequest('You cannot contact yourself');

  const contact = await prisma.contactHistory.create({ data: { passengerId: me.id, driverId, type } });
  res.status(201).json({ data: { contactId: contact.id, driverPhone: driver.user.phone, at: contact.createdAt } });
});

/** "Recent" tab: the latest contact with each driver, newest first. */
passengersRouter.get('/me/recent', async (req, res) => {
  const me = currentUser(req);
  const rows = await prisma.contactHistory.findMany({
    where: { passengerId: me.id },
    orderBy: { createdAt: 'desc' },
    distinct: ['driverId'],
    take: 30,
    include: {
      driver: { include: { motorcycle: true, user: { select: { fullName: true, accountStatus: true } } } },
    },
  });
  res.json({
    data: rows
      .filter((r) => r.driver.user.accountStatus === 'ACTIVE') // suspended drivers disappear from Recent too
      .map((r) => ({
        contactId: r.id,
        type: r.type,
        at: r.createdAt,
        driver: {
          id: r.driver.id,
          fullName: r.driver.user.fullName,
          area: r.driver.area,
          plateNumber: r.driver.motorcycle?.plateNumber ?? null,
          ...trustFor(r.driver.verificationStatus),
          isAvailable: isAvailable(r.driver, true),
        },
      })),
  });
});

/**
 * Live pickup point: the passenger's phone sends its GPS position here (or over
 * the WebSocket as `passenger:location`). It is pushed ONLY to drivers this
 * passenger called or messaged recently — see passengers.service.ts.
 */
passengersRouter.put('/me/location', validate({ body: locationSchema }), async (req, res) => {
  res.json({ data: await updatePassengerLocation(currentUser(req).id, req.body) });
});

/** Switch live location sharing on/off. Off = stored position erased. */
passengersRouter.patch('/me/location-sharing', validate({ body: locationSharingSchema }), async (req, res) => {
  res.json({ data: await setPassengerLocationSharing(currentUser(req).id, req.body.enabled) });
});
