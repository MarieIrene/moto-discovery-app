/**
 * /api/v1/discovery/*  — passengers looking for drivers.
 * Open to GUESTS too (no account needed to browse). Calling, messaging and
 * reporting a driver still require an account.
 */
import { Router } from 'express';
import { z } from 'zod';
import { optionalAuthenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { paginationQuery } from '../../lib/pagination';
import { browseDrivers, findNearbyDrivers } from './discovery.service';

export const discoveryRouter = Router();
discoveryRouter.use(optionalAuthenticate);

const booleanString = z
  .enum(['true', 'false'])
  .optional()
  .transform((v) => v === 'true');

const nearbyQuery = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce.number().positive().optional(),
  verifiedOnly: booleanString,
  search: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

discoveryRouter.get('/drivers/nearby', validate({ query: nearbyQuery }), async (req, res) => {
  const q = req.query as unknown as z.infer<typeof nearbyQuery>;
  // excludeUserId: a "Both" user never sees themself in the list
  res.json(await findNearbyDrivers({ ...q, excludeUserId: req.user?.id }));
});

const browseQuery = paginationQuery.extend({ search: z.string().trim().min(1).max(60).optional() });

discoveryRouter.get('/drivers', validate({ query: browseQuery }), async (req, res) => {
  const { search, ...page } = req.query as unknown as z.infer<typeof browseQuery>;
  res.json(await browseDrivers(page, search, req.user?.id));
});
