/**
 * /api/v1/admin/*  — administration console.
 * Every route: authenticate → requirePermission('...') → validate → handler.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { paginationQuery } from '../../lib/pagination';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { readKycFile } from '../../services/kycStorage';
import { emailField } from '../auth/auth.schemas';
import { audit } from './audit';
import * as admin from './admin.service';

export const adminRouter = Router();
adminRouter.use(authenticate);

const idParam = z.object({ id: z.string().uuid() });
const reasonBody = z.object({ reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500) });
const optionalReason = z.object({ reason: z.string().trim().max(500).optional() });
const boolQuery = z.enum(['true', 'false']).transform((v) => v === 'true').optional();
const id = (req: { params: unknown }) => String((req.params as { id: string }).id);

// ---------------------------------------------------------------- dashboard
adminRouter.get('/dashboard', requirePermission('dashboard:read'), async (_req, res) => {
  res.json({ data: await admin.dashboardStats() });
});

// ------------------------------------------------------------------ drivers
const driverListQuery = paginationQuery.extend({
  verificationStatus: z.enum(['UNVERIFIED', 'PENDING', 'APPROVED', 'REJECTED']).optional(),
  accountStatus: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  online: boolQuery,
  search: z.string().trim().min(1).max(60).optional(),
});

adminRouter.get('/drivers', requirePermission('users:read'), validate({ query: driverListQuery }), async (req, res) => {
  const { page, limit, ...filters } = req.query as unknown as z.infer<typeof driverListQuery>;
  res.json(await admin.listDrivers(filters, { page, limit }));
});

adminRouter.get('/drivers/:id', requirePermission('users:read'), validate({ params: idParam }), async (req, res) => {
  res.json({ data: await admin.getDriverDetail(id(req)) });
});

adminRouter.post(
  '/drivers/:id/approve',
  requirePermission('drivers:verify'),
  validate({ params: idParam, body: z.object({ note: z.string().trim().max(500).optional() }) }),
  async (req, res) => {
    res.json({ data: await admin.approveDriver(currentUser(req).id, id(req), req.body.note) });
  },
);

adminRouter.post(
  '/drivers/:id/reject',
  requirePermission('drivers:verify'),
  validate({ params: idParam, body: reasonBody }),
  async (req, res) => {
    res.json({ data: await admin.rejectDriver(currentUser(req).id, id(req), req.body.reason) });
  },
);

/** View a KYC document. Viewing personal documents is itself AUDITED. */
adminRouter.get('/kyc/documents/:id', requirePermission('kyc:read'), validate({ params: idParam }), async (req, res) => {
  const doc = await prisma.kycDocument.findUnique({ where: { id: id(req) } });
  if (!doc) throw AppError.notFound('Document');
  await prisma.$transaction((tx) =>
    audit(tx, { actorId: currentUser(req).id, action: 'KYC_DOCUMENT_VIEWED', targetType: 'KycDocument', targetId: doc.id }),
  );
  const content = await readKycFile(doc.storageKey);
  res.setHeader('Content-Type', doc.mimeType);
  res.setHeader('Cache-Control', 'no-store');
  res.send(content);
});

// ---------------------------------------------------- users (any role) ----
adminRouter.post(
  '/users/:id/suspend',
  requirePermission('users:suspend'),
  validate({ params: idParam, body: reasonBody }),
  async (req, res) => {
    res.json({ data: await admin.suspendUser(currentUser(req), id(req), req.body.reason) });
  },
);

adminRouter.post(
  '/users/:id/reactivate',
  requirePermission('users:suspend'),
  validate({ params: idParam, body: optionalReason }),
  async (req, res) => {
    res.json({ data: await admin.reactivateUser(currentUser(req), id(req), req.body.reason) });
  },
);

// --------------------------------------------------------------- passengers
const passengerListQuery = paginationQuery.extend({
  accountStatus: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  search: z.string().trim().min(1).max(60).optional(),
});

adminRouter.get('/passengers', requirePermission('users:read'), validate({ query: passengerListQuery }), async (req, res) => {
  const { page, limit, ...filters } = req.query as unknown as z.infer<typeof passengerListQuery>;
  res.json(await admin.listPassengers(filters, { page, limit }));
});

adminRouter.get('/passengers/:id', requirePermission('users:read'), validate({ params: idParam }), async (req, res) => {
  res.json({ data: await admin.getPassengerDetail(id(req)) });
});

// ------------------------------------------------------------------ reports
const reportListQuery = paginationQuery.extend({
  status: z.enum(['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED']).optional(),
  driverId: z.string().uuid().optional(),
});

adminRouter.get('/reports', requirePermission('reports:read'), validate({ query: reportListQuery }), async (req, res) => {
  const { page, limit, ...filters } = req.query as unknown as z.infer<typeof reportListQuery>;
  res.json(await admin.listReports(filters, { page, limit }));
});

adminRouter.get('/reports/:id', requirePermission('reports:read'), validate({ params: idParam }), async (req, res) => {
  res.json({ data: await admin.getReport(id(req)) });
});

adminRouter.patch(
  '/reports/:id/status',
  requirePermission('reports:manage'),
  validate({
    params: idParam,
    body: z.object({
      status: z.enum(['UNDER_REVIEW', 'RESOLVED', 'DISMISSED']),
      note: z.string().trim().min(3).max(1000).optional(),
    }),
  }),
  async (req, res) => {
    res.json({ data: await admin.changeReportStatus(currentUser(req).id, id(req), req.body.status, req.body.note) });
  },
);

adminRouter.post(
  '/reports/:id/notes',
  requirePermission('reports:manage'),
  validate({ params: idParam, body: z.object({ body: z.string().trim().min(3).max(1000) }) }),
  async (req, res) => {
    res.status(201).json({ data: await admin.addReportNote(currentUser(req).id, id(req), req.body.body) });
  },
);

// --------------------------------------------------------------- audit logs
const auditQuery = paginationQuery.extend({
  actorId: z.string().uuid().optional(),
  targetType: z.string().max(40).optional(),
  targetId: z.string().max(60).optional(),
  action: z.string().max(60).optional(),
});

adminRouter.get('/audit-logs', requirePermission('audit:read'), validate({ query: auditQuery }), async (req, res) => {
  const { page, limit, ...filters } = req.query as unknown as z.infer<typeof auditQuery>;
  res.json(await admin.listAuditLogs(filters, { page, limit }));
});

// ------------------------------------------------- admins (super admin) ---
adminRouter.get('/admins', requirePermission('admins:manage'), async (_req, res) => {
  res.json({ data: await admin.listAdmins() });
});

adminRouter.post(
  '/admins',
  requirePermission('admins:manage'),
  validate({
    body: z.object({
      fullName: z.string().trim().min(2).max(80),
      email: emailField,
      password: z.string().min(10, 'Admin passwords need at least 10 characters').max(72),
      role: z.enum(['ADMIN', 'SUPER_ADMIN']).default('ADMIN'),
    }),
  }),
  async (req, res) => {
    res.status(201).json({ data: await admin.createAdmin(currentUser(req).id, req.body) });
  },
);
