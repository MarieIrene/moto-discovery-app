/**
 * ROLE-BASED ACCESS CONTROL (RBAC) for administrators.
 * Each admin role gets a list of permissions. Routes say which permission they
 * need (e.g. `requirePermission('drivers:verify')`), never which role — so we
 * can change who may do what in ONE place.
 */
import type { Role } from '@prisma/client';

export const PERMISSIONS = [
  'dashboard:read',
  'users:read',
  'users:suspend', // suspend / reactivate passengers and drivers
  'drivers:verify', // approve / reject KYC
  'kyc:read', // view KYC documents (sensitive!)
  'reports:read',
  'reports:manage',
  'audit:read',
  'admins:manage', // create admins — super admin only
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ADMIN_PERMISSIONS: Permission[] = [
  'dashboard:read',
  'users:read',
  'users:suspend',
  'drivers:verify',
  'kyc:read',
  'reports:read',
  'reports:manage',
  'audit:read',
];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  PASSENGER: [],
  DRIVER: [],
  ADMIN: ADMIN_PERMISSIONS,
  SUPER_ADMIN: PERMISSIONS,
};

export function permissionsFor(roles: Role[]): Set<Permission> {
  return new Set(roles.flatMap((r) => ROLE_PERMISSIONS[r]));
}

export const isAdmin = (roles: Role[]) => roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
