/**
 * Access tokens are short-lived JWTs (default 15 minutes). The mobile app
 * sends one with every request:  Authorization: Bearer <token>
 * A JWT is signed with our secret, so nobody can forge or edit one.
 */
import jwt, { type SignOptions } from 'jsonwebtoken';
import type { Role } from '@prisma/client';
import { env } from '../config/env';

export interface AccessTokenPayload {
  sub: string; // user id
  roles: Role[];
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.ACCESS_TOKEN_TTL as SignOptions['expiresIn'],
    issuer: 'moto-discovery',
  });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: 'moto-discovery' });
  if (typeof decoded === 'string' || typeof decoded.sub !== 'string') {
    throw new Error('Malformed token');
  }
  return { sub: decoded.sub, roles: (decoded as unknown as AccessTokenPayload).roles ?? [] };
}
