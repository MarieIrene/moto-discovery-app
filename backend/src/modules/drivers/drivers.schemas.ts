import { z } from 'zod';
import { normalizePlate } from '../../lib/phone';

export const motorcycleSchema = z.object({
  plateNumber: z
    .string()
    .trim()
    .transform((v, ctx) => {
      const p = normalizePlate(v);
      if (!p) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Plate must look like "RC 123 A"' });
        return z.NEVER;
      }
      return p;
    }),
  make: z.string().trim().min(2).max(40),
  model: z.string().trim().min(1).max(40),
  color: z.string().trim().min(2).max(30),
  year: z.number().int().min(1980).max(new Date().getFullYear() + 1).optional(),
});

export const registerDriverSchema = z.object({
  bio: z.string().trim().max(300).optional(),
  area: z.string().trim().max(80).optional(),
  motorcycle: motorcycleSchema,
});

export const updateDriverSchema = z
  .object({
    bio: z.string().trim().max(300).nullable().optional(),
    area: z.string().trim().max(80).nullable().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'Nothing to update' });

export const availabilitySchema = z.object({ isOnline: z.boolean() });

export const locationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyMeters: z.number().min(0).max(10_000).optional(),
});

export const locationSharingSchema = z.object({ enabled: z.boolean() });

export const KYC_FIELDS = ['NATIONAL_ID', 'DRIVING_LICENSE', 'MOTORCYCLE_REGISTRATION', 'INSURANCE', 'SELFIE'] as const;
export const REQUIRED_KYC: readonly (typeof KYC_FIELDS)[number][] = ['NATIONAL_ID', 'DRIVING_LICENSE', 'SELFIE'];
