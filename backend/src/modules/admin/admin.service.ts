/**
 * ADMINISTRATION LOGIC.
 * Every state-changing function:
 *   1. checks the current state is valid for the action (e.g. only PENDING can be approved)
 *   2. runs inside a TRANSACTION
 *   3. writes an AUDIT LOG row
 *   4. sends the affected user a NOTIFICATION
 */
import bcrypt from 'bcryptjs';
import type { AccountStatus, Prisma, ReportStatus, Role, VerificationStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { paginated, toSkipTake, type Pagination } from '../../lib/pagination';
import { env } from '../../config/env';
import { audit } from './audit';
import { notify } from '../notifications/notification.service';
import { revokeAllForUser } from '../auth/token.service';
import { presentUser } from '../users/user.presenter';
import { isAvailable, trustFor } from '../drivers/driver.presenter';
import { emitToUser } from '../../realtime/emitter';

// ----------------------------------------------------------- dashboard -----
export async function dashboardStats() {
  const staleCutoff = new Date(Date.now() - env.LOCATION_STALE_MINUTES * 60_000);
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

  const [passengers, drivers, byVerification, onlineNow, suspended, reportsByStatus, newUsers7d, pendingKyc] =
    await prisma.$transaction([
      prisma.user.count({ where: { roles: { has: 'PASSENGER' } } }),
      prisma.driver.count(),
      prisma.driver.groupBy({ by: ['verificationStatus'], orderBy: { verificationStatus: 'asc' }, _count: { _all: true } }),
      prisma.driver.count({
        where: {
          isOnline: true,
          locationSharingEnabled: true,
          lastLocationAt: { gte: staleCutoff },
          user: { accountStatus: 'ACTIVE' },
        },
      }),
      prisma.user.count({ where: { accountStatus: 'SUSPENDED' } }),
      prisma.report.groupBy({ by: ['status'], orderBy: { status: 'asc' }, _count: { _all: true } }),
      prisma.user.count({ where: { createdAt: { gte: weekAgo } } }),
      prisma.kycSubmission.count({ where: { status: 'PENDING' } }),
    ]);

  const verification: Record<VerificationStatus, number> = { UNVERIFIED: 0, PENDING: 0, APPROVED: 0, REJECTED: 0 };
  for (const row of byVerification) verification[row.verificationStatus] = (row._count as { _all: number })._all;
  const reports: Record<ReportStatus, number> = { OPEN: 0, UNDER_REVIEW: 0, RESOLVED: 0, DISMISSED: 0 };
  for (const row of reportsByStatus) reports[row.status] = (row._count as { _all: number })._all;

  return {
    passengers,
    drivers: { total: drivers, availableNow: onlineNow, ...verification },
    suspendedAccounts: suspended,
    pendingKycSubmissions: pendingKyc,
    reports,
    newUsersLast7Days: newUsers7d,
    generatedAt: new Date(),
  };
}

// -------------------------------------------------------------- drivers ----
export interface DriverFilters {
  verificationStatus?: VerificationStatus;
  accountStatus?: AccountStatus;
  online?: boolean;
  search?: string;
}

export async function listDrivers(f: DriverFilters, page: Pagination) {
  const where: Prisma.DriverWhereInput = {
    ...(f.verificationStatus ? { verificationStatus: f.verificationStatus } : {}),
    ...(f.accountStatus ? { user: { accountStatus: f.accountStatus } } : {}),
    ...(f.online !== undefined ? { isOnline: f.online } : {}),
    ...(f.search
      ? {
          OR: [
            { user: { fullName: { contains: f.search, mode: 'insensitive' } } },
            { user: { phone: { contains: f.search } } },
            { motorcycle: { plateNumber: { contains: f.search, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.driver.findMany({
      where,
      include: {
        motorcycle: true,
        user: { select: { id: true, fullName: true, phone: true, email: true, accountStatus: true } },
        _count: { select: { reports: true } },
      },
      orderBy: { createdAt: 'desc' },
      ...toSkipTake(page),
    }),
    prisma.driver.count({ where }),
  ]);
  return paginated(
    items.map((d) => ({
      id: d.id,
      user: d.user,
      area: d.area,
      verificationStatus: d.verificationStatus,
      ...trustFor(d.verificationStatus),
      isOnline: d.isOnline,
      isAvailable: isAvailable(d, d.user.accountStatus === 'ACTIVE'),
      plateNumber: d.motorcycle?.plateNumber ?? null,
      reportsCount: d._count.reports,
      createdAt: d.createdAt,
    })),
    total,
    page,
  );
}

export async function getDriverDetail(driverId: string) {
  const d = await prisma.driver.findUnique({
    where: { id: driverId },
    include: {
      motorcycle: true,
      user: true,
      kycSubmissions: {
        orderBy: { createdAt: 'desc' },
        include: {
          documents: { select: { id: true, type: true, mimeType: true, sizeBytes: true, createdAt: true } },
          reviewedBy: { select: { id: true, fullName: true } },
        },
      },
      reports: { orderBy: { createdAt: 'desc' }, take: 10 },
      _count: { select: { contacts: true, reports: true } },
    },
  });
  if (!d) throw AppError.notFound('Driver');
  const { user, ...rest } = d;
  return { ...rest, user: presentUser(user), ...trustFor(d.verificationStatus) };
}

async function latestPendingSubmission(tx: Prisma.TransactionClient, driverId: string) {
  const s = await tx.kycSubmission.findFirst({ where: { driverId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
  if (!s) throw new AppError(409, 'NO_PENDING_SUBMISSION', 'This driver has no documents waiting for review');
  return s;
}

export async function approveDriver(adminId: string, driverId: string, note?: string) {
  return prisma.$transaction(async (tx) => {
    const d = await tx.driver.findUnique({ where: { id: driverId } });
    if (!d) throw AppError.notFound('Driver');
    if (d.verificationStatus !== 'PENDING') {
      throw new AppError(409, 'INVALID_STATE', `Only PENDING drivers can be approved (current: ${d.verificationStatus})`);
    }
    const submission = await latestPendingSubmission(tx, driverId);
    const now = new Date();
    await tx.kycSubmission.update({
      where: { id: submission.id },
      data: { status: 'APPROVED', reviewNote: note, reviewedById: adminId, reviewedAt: now },
    });
    const updated = await tx.driver.update({
      where: { id: driverId },
      data: { verificationStatus: 'APPROVED', verificationNote: null, verifiedAt: now },
    });
    await audit(tx, { actorId: adminId, action: 'DRIVER_APPROVED', targetType: 'Driver', targetId: driverId, reason: note, metadata: { submissionId: submission.id } });
    await notify(
      { userId: d.userId, type: 'VERIFICATION_UPDATE', title: 'You are verified ✅', body: 'Passengers now see you as a verified driver.' },
      tx,
    );
    return updated;
  });
}

export async function rejectDriver(adminId: string, driverId: string, reason: string) {
  return prisma.$transaction(async (tx) => {
    const d = await tx.driver.findUnique({ where: { id: driverId } });
    if (!d) throw AppError.notFound('Driver');
    if (d.verificationStatus !== 'PENDING') {
      throw new AppError(409, 'INVALID_STATE', `Only PENDING drivers can be rejected (current: ${d.verificationStatus})`);
    }
    const submission = await latestPendingSubmission(tx, driverId);
    await tx.kycSubmission.update({
      where: { id: submission.id },
      data: { status: 'REJECTED', reviewNote: reason, reviewedById: adminId, reviewedAt: new Date() },
    });
    const updated = await tx.driver.update({
      where: { id: driverId },
      data: { verificationStatus: 'REJECTED', verificationNote: reason, isOnline: false },
    });
    await audit(tx, { actorId: adminId, action: 'DRIVER_REJECTED', targetType: 'Driver', targetId: driverId, reason, metadata: { submissionId: submission.id } });
    await notify(
      { userId: d.userId, type: 'VERIFICATION_UPDATE', title: 'Verification not approved', body: `Reason: ${reason}. Please resubmit your documents.` },
      tx,
    );
    return updated;
  });
}

// ------------------------------------------------- suspend / reactivate ----

/** Who may suspend whom: nobody touches a SUPER_ADMIN; only a SUPER_ADMIN touches an ADMIN. */
function assertCanModerate(actorRoles: Role[], targetRoles: Role[], actorId: string, targetId: string) {
  if (actorId === targetId) throw AppError.forbidden('You cannot change your own account status');
  if (targetRoles.includes('SUPER_ADMIN')) throw AppError.forbidden('A super admin cannot be suspended');
  if (targetRoles.includes('ADMIN') && !actorRoles.includes('SUPER_ADMIN')) {
    throw AppError.forbidden('Only a super admin can suspend another admin');
  }
}

export async function suspendUser(actor: { id: string; roles: Role[] }, userId: string, reason: string) {
  const result = await prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id: userId } });
    if (!target) throw AppError.notFound('User');
    assertCanModerate(actor.roles, target.roles, actor.id, userId);
    if (target.accountStatus === 'SUSPENDED') throw new AppError(409, 'INVALID_STATE', 'User is already suspended');

    const user = await tx.user.update({
      where: { id: userId },
      data: { accountStatus: 'SUSPENDED', suspendedReason: reason, suspendedAt: new Date() },
    });
    // A suspended driver is immediately removed from discovery
    await tx.driver.updateMany({ where: { userId }, data: { isOnline: false } });
    await revokeAllForUser(userId, tx); // logs them out everywhere
    await audit(tx, { actorId: actor.id, action: 'USER_SUSPENDED', targetType: 'User', targetId: userId, reason });
    await notify(
      { userId, type: 'ACCOUNT_STATUS', title: 'Account suspended', body: `Your account has been suspended. Reason: ${reason}` },
      tx,
    );
    return user;
  });
  emitToUser(userId, 'account:suspended', { reason });
  return presentUser(result);
}

export async function reactivateUser(actor: { id: string; roles: Role[] }, userId: string, reason?: string) {
  const result = await prisma.$transaction(async (tx) => {
    const target = await tx.user.findUnique({ where: { id: userId } });
    if (!target) throw AppError.notFound('User');
    assertCanModerate(actor.roles, target.roles, actor.id, userId);
    if (target.accountStatus === 'ACTIVE') throw new AppError(409, 'INVALID_STATE', 'User is already active');

    const user = await tx.user.update({
      where: { id: userId },
      data: { accountStatus: 'ACTIVE', suspendedReason: null, suspendedAt: null },
    });
    await audit(tx, { actorId: actor.id, action: 'USER_REACTIVATED', targetType: 'User', targetId: userId, reason });
    await notify(
      { userId, type: 'ACCOUNT_STATUS', title: 'Account reactivated', body: 'Welcome back! Your account is active again.' },
      tx,
    );
    return user;
  });
  return presentUser(result);
}

// ------------------------------------------------------------ passengers ---
export async function listPassengers(f: { accountStatus?: AccountStatus; search?: string }, page: Pagination) {
  const where: Prisma.UserWhereInput = {
    roles: { has: 'PASSENGER' },
    ...(f.accountStatus ? { accountStatus: f.accountStatus } : {}),
    ...(f.search
      ? {
          OR: [
            { fullName: { contains: f.search, mode: 'insensitive' } },
            { phone: { contains: f.search } },
            { email: { contains: f.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { contactsMade: true, reportsFiled: true } } },
      ...toSkipTake(page),
    }),
    prisma.user.count({ where }),
  ]);
  return paginated(
    items.map((u) => ({ ...presentUser(u), contactsCount: u._count.contactsMade, reportsFiled: u._count.reportsFiled })),
    total,
    page,
  );
}

export async function getPassengerDetail(userId: string) {
  const u = await prisma.user.findFirst({
    where: { id: userId, roles: { has: 'PASSENGER' } },
    include: {
      passengerProfile: true,
      reportsFiled: { orderBy: { createdAt: 'desc' }, take: 10 },
      contactsMade: {
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { driver: { select: { id: true, user: { select: { fullName: true } } } } },
      },
    },
  });
  if (!u) throw AppError.notFound('Passenger');
  return {
    ...presentUser(u),
    suspendedReason: u.suspendedReason,
    passengerProfile: u.passengerProfile,
    recentReports: u.reportsFiled,
    recentContacts: u.contactsMade,
  };
}

// --------------------------------------------------------------- reports ---

/** Allowed status changes (a small "state machine"). */
export const REPORT_TRANSITIONS: Record<ReportStatus, ReportStatus[]> = {
  OPEN: ['UNDER_REVIEW', 'DISMISSED'],
  UNDER_REVIEW: ['RESOLVED', 'DISMISSED'],
  RESOLVED: [],
  DISMISSED: [],
};

export function canTransition(from: ReportStatus, to: ReportStatus) {
  return REPORT_TRANSITIONS[from].includes(to);
}

export async function listReports(f: { status?: ReportStatus; driverId?: string }, page: Pagination) {
  const where: Prisma.ReportWhereInput = {
    ...(f.status ? { status: f.status } : {}),
    ...(f.driverId ? { driverId: f.driverId } : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.report.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        reporter: { select: { id: true, fullName: true } },
        driver: { select: { id: true, user: { select: { fullName: true } } } },
        _count: { select: { notes: true } },
      },
      ...toSkipTake(page),
    }),
    prisma.report.count({ where }),
  ]);
  return paginated(items, total, page);
}

export async function getReport(reportId: string) {
  const r = await prisma.report.findUnique({
    where: { id: reportId },
    include: {
      reporter: { select: { id: true, fullName: true, phone: true } },
      driver: { include: { user: { select: { id: true, fullName: true, accountStatus: true } }, motorcycle: true } },
      notes: { orderBy: { createdAt: 'asc' }, include: { author: { select: { id: true, fullName: true } } } },
    },
  });
  if (!r) throw AppError.notFound('Report');
  return r;
}

export async function changeReportStatus(adminId: string, reportId: string, status: ReportStatus, note?: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.report.findUnique({ where: { id: reportId } });
    if (!r) throw AppError.notFound('Report');
    if (!canTransition(r.status, status)) {
      throw new AppError(409, 'INVALID_TRANSITION', `Cannot move a report from ${r.status} to ${status}`);
    }
    if ((status === 'RESOLVED' || status === 'DISMISSED') && !note) {
      throw AppError.badRequest('A note is required when closing a report');
    }
    const updated = await tx.report.update({
      where: { id: reportId },
      data: { status, resolvedAt: status === 'RESOLVED' || status === 'DISMISSED' ? new Date() : null },
    });
    if (note) await tx.reportNote.create({ data: { reportId, authorId: adminId, body: note } });
    await audit(tx, {
      actorId: adminId,
      action: 'REPORT_STATUS_CHANGED',
      targetType: 'Report',
      targetId: reportId,
      reason: note,
      metadata: { from: r.status, to: status },
    });
    await notify(
      {
        userId: r.reporterId,
        type: 'REPORT_STATUS',
        title: 'Update on your report',
        body: `Your report is now: ${status.replace('_', ' ').toLowerCase()}.`,
        data: { reportId },
      },
      tx,
    );
    return updated;
  });
}

export async function addReportNote(adminId: string, reportId: string, body: string) {
  return prisma.$transaction(async (tx) => {
    const r = await tx.report.findUnique({ where: { id: reportId } });
    if (!r) throw AppError.notFound('Report');
    const note = await tx.reportNote.create({ data: { reportId, authorId: adminId, body } });
    await audit(tx, { actorId: adminId, action: 'REPORT_NOTE_ADDED', targetType: 'Report', targetId: reportId });
    return note;
  });
}

// ------------------------------------------------------------ audit logs ---
export async function listAuditLogs(
  f: { actorId?: string; targetType?: string; targetId?: string; action?: string },
  page: Pagination,
) {
  const where: Prisma.AuditLogWhereInput = {
    ...(f.actorId ? { actorId: f.actorId } : {}),
    ...(f.targetType ? { targetType: f.targetType } : {}),
    ...(f.targetId ? { targetId: f.targetId } : {}),
    ...(f.action ? { action: f.action } : {}),
  };
  const [items, total] = await prisma.$transaction([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: { actor: { select: { id: true, fullName: true } } },
      ...toSkipTake(page),
    }),
    prisma.auditLog.count({ where }),
  ]);
  return paginated(items, total, page);
}

// ---------------------------------------------------------------- admins ---
export async function listAdmins() {
  const admins = await prisma.user.findMany({
    where: { roles: { hasSome: ['ADMIN', 'SUPER_ADMIN'] } },
    orderBy: { createdAt: 'asc' },
  });
  return admins.map(presentUser);
}

export async function createAdmin(
  actorId: string,
  input: { fullName: string; email: string; password: string; role: 'ADMIN' | 'SUPER_ADMIN' },
) {
  const passwordHash = await bcrypt.hash(input.password, 12);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: {
        fullName: input.fullName,
        email: input.email,
        emailVerified: true,
        passwordHash,
        roles: [input.role],
      },
    });
    await audit(tx, { actorId, action: 'ADMIN_CREATED', targetType: 'User', targetId: u.id, metadata: { role: input.role } });
    return u;
  });
  return presentUser(user);
}
