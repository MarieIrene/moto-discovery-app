/**
 * ACCESS + REFRESH TOKENS
 *
 *  access token  → short-lived JWT (15 min) sent on every request
 *  refresh token → long random string (30 days) used ONLY to get a new pair
 *
 * Refresh-token ROTATION: each refresh token works exactly once. Using it gives
 * you a new one and revokes the old. If someone ever presents an already-used
 * token, it was probably stolen → we revoke ALL of that user's sessions.
 */
import type { Prisma, User } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { randomToken, sha256 } from '../../lib/crypto';
import { signAccessToken } from '../../lib/jwt';

export interface ClientMeta {
  userAgent?: string;
  ip?: string;
}

const refreshExpiry = () => new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);

export async function issueTokenPair(user: Pick<User, 'id' | 'roles'>, meta: ClientMeta) {
  const refreshToken = randomToken();
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: sha256(refreshToken),
      expiresAt: refreshExpiry(),
      userAgent: meta.userAgent?.slice(0, 255),
      ip: meta.ip,
    },
  });
  return {
    accessToken: signAccessToken({ sub: user.id, roles: user.roles }),
    refreshToken,
    tokenType: 'Bearer' as const,
    expiresIn: env.ACCESS_TOKEN_TTL,
  };
}

export async function rotateRefreshToken(presented: string, meta: ClientMeta) {
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: sha256(presented) },
    include: { user: { select: { id: true, roles: true, accountStatus: true } } },
  });
  if (!stored) throw new AppError(401, 'REFRESH_INVALID', 'Invalid refresh token');

  if (stored.revokedAt) {
    // REUSE DETECTED → kill every session of this user
    await prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw new AppError(401, 'REFRESH_REUSED', 'Session expired, please sign in again');
  }
  if (stored.expiresAt < new Date()) throw new AppError(401, 'REFRESH_EXPIRED', 'Session expired');
  if (stored.user.accountStatus === 'SUSPENDED') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended');
  }

  const newToken = randomToken();
  // Transaction: either BOTH happen (new token created + old revoked) or neither.
  await prisma.$transaction(async (tx) => {
    const created = await tx.refreshToken.create({
      data: {
        userId: stored.userId,
        tokenHash: sha256(newToken),
        expiresAt: refreshExpiry(),
        userAgent: meta.userAgent?.slice(0, 255),
        ip: meta.ip,
      },
    });
    // `revokedAt: null` in the WHERE makes this safe against two parallel refreshes
    const { count } = await tx.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date(), replacedById: created.id },
    });
    if (count === 0) throw new AppError(401, 'REFRESH_REUSED', 'Session expired, please sign in again');
  });

  return {
    accessToken: signAccessToken({ sub: stored.user.id, roles: stored.user.roles }),
    refreshToken: newToken,
    tokenType: 'Bearer' as const,
    expiresIn: env.ACCESS_TOKEN_TTL,
  };
}

export async function revokeRefreshToken(presented: string) {
  await prisma.refreshToken.updateMany({
    where: { tokenHash: sha256(presented), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function revokeAllForUser(userId: string, tx: Prisma.TransactionClient = prisma) {
  await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}
