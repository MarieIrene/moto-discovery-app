/**
 * Teaches TypeScript that, after the `authenticate` middleware runs,
 * every request carries `req.user` (the logged-in user).
 */
import type { Role } from '@prisma/client';

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        roles: Role[];
      };
    }
  }
}

export {};
