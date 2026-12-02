/**
 * "Presenters" decide what leaves the server. We NEVER send passwordHash,
 * googleId or other internal columns to the client.
 */
import type { User } from '@prisma/client';

export function presentUser(u: User) {
  return {
    id: u.id,
    fullName: u.fullName,
    phone: u.phone,
    email: u.email,
    phoneVerified: u.phoneVerified,
    emailVerified: u.emailVerified,
    roles: u.roles,
    accountStatus: u.accountStatus,
    hasPassword: Boolean(u.passwordHash),
    createdAt: u.createdAt,
  };
}
