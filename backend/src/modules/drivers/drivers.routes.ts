/**
 * /api/v1/drivers/me/*  — the driver's own screens (Driver mode in the app).
 * /api/v1/drivers/:id   — public driver profile (Passenger mode, guests allowed).
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, optionalAuthenticate, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { haversineKm } from '../../lib/geo';
import { isAdmin } from '../../config/permissions';
import { kycUpload, readKycFile } from '../../services/kycStorage';
import * as drivers from './drivers.service';
import { presentPublicDriver } from './driver.presenter';
import { passengersForDriver } from '../passengers/passengers.service';
import {
  KYC_FIELDS,
  availabilitySchema,
  locationSchema,
  locationSharingSchema,
  motorcycleSchema,
  registerDriverSchema,
  updateDriverSchema,
} from './drivers.schemas';

export const driversRouter = Router();
// Everything under /me needs a signed-in user; the public profile does not.
driversRouter.use('/me', authenticate);

const idParam = z.object({ id: z.string().uuid() });

// ---- become a driver (any signed-in user) -------------------------------
driversRouter.post('/me', validate({ body: registerDriverSchema }), async (req, res) => {
  const d = await drivers.registerDriver(currentUser(req).id, req.body);
  res.status(201).json({ data: drivers.presentOwnDriver(d) });
});

// ---- everything below requires the DRIVER role ----------------------------
const driverOnly = requireRole('DRIVER');

driversRouter.get('/me', driverOnly, async (req, res) => {
  res.json({ data: drivers.presentOwnDriver(await drivers.getMyDriver(currentUser(req).id)) });
});

driversRouter.patch('/me', driverOnly, validate({ body: updateDriverSchema }), async (req, res) => {
  res.json({ data: drivers.presentOwnDriver(await drivers.updateDriver(currentUser(req).id, req.body)) });
});

driversRouter.put('/me/motorcycle', driverOnly, validate({ body: motorcycleSchema }), async (req, res) => {
  res.json({ data: drivers.presentOwnDriver(await drivers.upsertMotorcycle(currentUser(req).id, req.body)) });
});

driversRouter.patch('/me/availability', driverOnly, validate({ body: availabilitySchema }), async (req, res) => {
  res.json({ data: drivers.presentOwnDriver(await drivers.setAvailability(currentUser(req).id, req.body.isOnline)) });
});

driversRouter.put('/me/location', driverOnly, validate({ body: locationSchema }), async (req, res) => {
  res.json({ data: await drivers.updateLocation(currentUser(req).id, req.body) });
});

driversRouter.patch('/me/location-sharing', driverOnly, validate({ body: locationSharingSchema }), async (req, res) => {
  res.json({ data: drivers.presentOwnDriver(await drivers.setLocationSharing(currentUser(req).id, req.body.enabled)) });
});

driversRouter.get('/me/contacts', driverOnly, async (req, res) => {
  res.json({ data: await drivers.myContacts(currentUser(req).id, 50) });
});

/** Passengers who contacted me recently, with their live pickup point (if shared). */
driversRouter.get('/me/passengers', driverOnly, async (req, res) => {
  res.json({ data: await passengersForDriver(currentUser(req).id) });
});

// KYC upload: multipart/form-data with one file per document type
driversRouter.post(
  '/me/kyc',
  driverOnly,
  kycUpload.fields(KYC_FIELDS.map((name) => ({ name, maxCount: 1 }))),
  async (req, res) => {
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const submission = await drivers.submitKyc(currentUser(req).id, files);
    res.status(201).json({ data: submission });
  },
);

driversRouter.get('/me/kyc', driverOnly, async (req, res) => {
  res.json({ data: await drivers.listMyKyc(currentUser(req).id) });
});

/** Download one of MY documents (decrypted on the fly). */
driversRouter.get('/me/kyc/documents/:id', driverOnly, validate({ params: idParam }), async (req, res) => {
  const me = currentUser(req);
  const doc = await prisma.kycDocument.findFirst({
    where: { id: String(req.params.id), submission: { driver: { userId: me.id } } }, // ownership check
  });
  if (!doc) throw AppError.notFound('Document');
  const content = await readKycFile(doc.storageKey);
  res.setHeader('Content-Type', doc.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.send(content);
});

// ---- public driver profile (seen by passengers) ---------------------------
const profileQuery = z.object({
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

driversRouter.get('/:id', optionalAuthenticate, validate({ params: idParam, query: profileQuery }), async (req, res) => {
  const roles = req.user?.roles ?? []; // guests have no roles
  const { lat, lng } = req.query as unknown as z.infer<typeof profileQuery>;
  const d = await prisma.driver.findUnique({
    where: { id: String(req.params.id) },
    include: { motorcycle: true, user: { select: { fullName: true, accountStatus: true } } },
  });
  // Suspended drivers are invisible to passengers (admins can still see them via /admin)
  if (!d || (d.user.accountStatus === 'SUSPENDED' && !isAdmin(roles))) throw AppError.notFound('Driver');

  const profile = presentPublicDriver(d);
  const distanceKm =
    lat !== undefined && lng !== undefined && profile.location
      ? Math.round(haversineKm(lat, lng, d.latitude!, d.longitude!) * 100) / 100
      : null;
  res.json({ data: { ...profile, distanceKm } });
});
