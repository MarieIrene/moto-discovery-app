/// <reference path="../types/express.d.ts" />
/**
 * AUTH MIDDLEWARE — runs BEFORE a route handler.
 *
 *  authenticate        → "Who are you?"  Reads the Bearer token, verifies it,
 *                         loads the user and blocks suspended accounts.
 *  optionalAuthenticate → same, but a request WITHOUT a token is let through
 *                         as a guest (req.user stays undefined).
 *  requireRole(...)    → "Are you a DRIVER / PASSENGER?"
 *  requirePermission() → "Are you an admin allowed to do THIS action?"
 */
import type { NextFunction, Request, Response } from 'express';
import type { Role } from '@prisma/client';
import { verifyAccessToken } from '../lib/jwt';
import { prisma } from '../lib/prisma';
import { AppError } from '../lib/errors';
import { permissionsFor, type Permission } from '../config/permissions';

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return next(AppError.unauthorized());

  let userId: string;
  try {
    userId = verifyAccessToken(header.slice(7)).sub;
  } catch {
    return next(new AppError(401, 'TOKEN_INVALID', 'Access token is invalid or expired'));
  }

  // We look the user up on every request (fast: primary-key lookup). This means
  // a suspension or role change takes effect IMMEDIATELY, not after the token expires.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, roles: true, accountStatus: true },
  });
  if (!user) return next(AppError.unauthorized('Account no longer exists'));
  if (user.accountStatus === 'SUSPENDED') {
    return next(new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended. Contact support.'));
  }

  req.user = { id: user.id, roles: user.roles };
  next();
}

/**
 * For screens guests may use (browsing drivers without an account).
 * No Authorization header → continue as a guest.
 * A header that is present but invalid → 401, so the app knows to refresh its token.
 */
export function optionalAuthenticate(req: Request, res: Response, next: NextFunction) {
  if (!req.headers.authorization) return next();
  return authenticate(req, res, next);
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(AppError.unauthorized());
    if (!roles.some((r) => req.user!.roles.includes(r))) {
      return next(AppError.forbidden(`This action requires role: ${roles.join(' or ')}`));
    }
    next();
  };
}

export function requirePermission(...needed: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(AppError.unauthorized());
    const granted = permissionsFor(req.user.roles);
    if (!needed.every((p) => granted.has(p))) {
      return next(AppError.forbidden(`Missing permission: ${needed.join(', ')}`));
    }
    next();
  };
}

/** Small helper so handlers can write `const me = currentUser(req)` safely. */
export function currentUser(req: Request) {
  if (!req.user) throw AppError.unauthorized();
  return req.user;
}
