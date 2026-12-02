/**
 * /api/v1/reports — a passenger reports a driver ("Report this driver").
 * Admins handle reports through /api/v1/admin/reports.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { paginated, paginationQuery, toSkipTake } from '../../lib/pagination';

export const reportsRouter = Router();
reportsRouter.use(authenticate);

const createReportSchema = z.object({
  driverId: z.string().uuid(),
  reason: z.enum(['UNSAFE_DRIVING', 'HARASSMENT', 'OVERCHARGING', 'NO_SHOW', 'FAKE_PROFILE', 'OTHER']),
  description: z.string().trim().min(10, 'Please describe what happened (at least 10 characters)').max(1000),
});

reportsRouter.post('/', validate({ body: createReportSchema }), async (req, res) => {
  const me = currentUser(req);
  const input = req.body as z.infer<typeof createReportSchema>;

  const driver = await prisma.driver.findUnique({ where: { id: input.driverId } });
  if (!driver) throw AppError.notFound('Driver');
  if (driver.userId === me.id) throw AppError.badRequest('You cannot report yourself');

  // Anti-spam: one open report per passenger per driver
  const open = await prisma.report.findFirst({
    where: { reporterId: me.id, driverId: input.driverId, status: { in: ['OPEN', 'UNDER_REVIEW'] } },
  });
  if (open) throw AppError.conflict('You already have an open report about this driver');

  const report = await prisma.report.create({ data: { ...input, reporterId: me.id } });
  res.status(201).json({ data: report });
});

reportsRouter.get('/mine', validate({ query: paginationQuery }), async (req, res) => {
  const me = currentUser(req);
  const page = req.query as unknown as z.infer<typeof paginationQuery>;
  const where = { reporterId: me.id };
  const [items, total] = await prisma.$transaction([
    prisma.report.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      ...toSkipTake(page),
      select: {
        id: true,
        reason: true,
        description: true,
        status: true,
        createdAt: true,
        resolvedAt: true,
        driver: { select: { id: true, user: { select: { fullName: true } } } },
      },
    }),
    prisma.report.count({ where }),
  ]);
  res.json(paginated(items, total, page));
});
