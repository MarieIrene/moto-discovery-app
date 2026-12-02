/**
 * Shapes of the data each auth endpoint accepts (validated by Zod).
 */
import { z } from 'zod';
import { normalizeRwandaPhone } from '../../lib/phone';

export const phoneField = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const p = normalizeRwandaPhone(v);
    if (!p) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid Rwandan mobile number' });
      return z.NEVER;
    }
    return p;
  });

export const emailField = z.string().trim().toLowerCase().email('Enter a valid e-mail address');

export const passwordField = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(72)
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a number');

/** "identifier" = phone number OR e-mail. */
export const identifierField = z
  .string()
  .trim()
  .min(3)
  .transform((v, ctx) => {
    if (v.includes('@')) {
      const r = emailField.safeParse(v);
      if (!r.success) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid e-mail' });
        return z.NEVER;
      }
      return { kind: 'email' as const, value: r.data };
    }
    const p = normalizeRwandaPhone(v);
    if (!p) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Invalid phone number' });
      return z.NEVER;
    }
    return { kind: 'phone' as const, value: p };
  });

export type Identifier = z.infer<typeof identifierField>;

export const registerSchema = z
  .object({
    fullName: z.string().trim().min(2).max(80),
    phone: phoneField.optional(),
    email: emailField.optional(),
    password: passwordField.optional(),
    accountType: z.enum(['PASSENGER', 'DRIVER', 'BOTH']).default('PASSENGER'),
  })
  .refine((d) => d.phone || d.email, { message: 'Provide a phone number or an e-mail', path: ['phone'] });

export const requestOtpSchema = z.object({
  identifier: identifierField,
  purpose: z.enum(['VERIFY_CONTACT', 'LOGIN']),
});

export const verifyOtpSchema = z.object({
  identifier: identifierField,
  purpose: z.enum(['VERIFY_CONTACT', 'LOGIN']),
  code: z.string().regex(/^\d{6}$/, 'The code has 6 digits'),
});

export const loginSchema = z.object({
  identifier: identifierField,
  password: z.string().min(1),
});

export const googleSchema = z.object({ idToken: z.string().min(10) });

export const refreshSchema = z.object({ refreshToken: z.string().min(20) });

/** "Forgot password" step 1: send a reset code to this phone / e-mail. */
export const forgotPasswordSchema = z.object({ identifier: identifierField });

/** "Forgot password" step 2: the code we sent + the new password. */
export const resetPasswordSchema = z.object({
  identifier: identifierField,
  code: z.string().regex(/^\d{6}$/, 'The code has 6 digits'),
  newPassword: passwordField,
});

/** Signed-in user changes their password (current one required if they have one). */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).optional(),
  newPassword: passwordField,
});
