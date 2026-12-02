/**
 * /api/v1/users/me — things every signed-in user can do with their own account.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import { emailField, phoneField } from '../auth/auth.schemas';
import { issueOtp } from '../auth/otp.service';
import { presentUser } from './user.presenter';

export const usersRouter = Router();
usersRouter.use(authenticate);

const updateMeSchema = z
  .object({
    fullName: z.string().trim().min(2).max(80).optional(),
    phone: phoneField.optional(),
    email: emailField.optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: 'Nothing to update' });

/** Update name / phone / e-mail. A NEW phone or e-mail must be re-verified by OTP. */
usersRouter.patch('/me', validate({ body: updateMeSchema }), async (req, res) => {
  const me = currentUser(req);
  const before = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
  const { fullName, phone, email } = req.body as z.infer<typeof updateMeSchema>;

  const phoneChanged = phone !== undefined && phone !== before.phone;
  const emailChanged = email !== undefined && email !== before.email;

  const user = await prisma.user.update({
    where: { id: me.id },
    data: {
      fullName,
      ...(phoneChanged ? { phone, phoneVerified: false } : {}),
      ...(emailChanged ? { email, emailVerified: false } : {}),
    },
  });
  if (phoneChanged) await issueOtp(phone!, 'SMS', 'VERIFY_CONTACT');
  if (emailChanged) await issueOtp(email!, 'EMAIL', 'VERIFY_CONTACT');

  res.json({ data: { user: presentUser(user), verificationSent: { phone: phoneChanged, email: emailChanged } } });
});

const addRoleSchema = z.object({ role: z.enum(['PASSENGER', 'DRIVER']) });

/**
 * Add a role to my account (the app's "Both" option / switching modes).
 * Users can NEVER give themselves ADMIN — only PASSENGER or DRIVER.
 */
usersRouter.post('/me/roles', validate({ body: addRoleSchema }), async (req, res) => {
  const me = currentUser(req);
  const role = (req.body as z.infer<typeof addRoleSchema>).role;
  if (me.roles.includes(role)) throw AppError.conflict(`You already have the ${role} role`);

  const user = await prisma.$transaction(async (tx) => {
    if (role === 'PASSENGER') await tx.passengerProfile.upsert({ where: { userId: me.id }, create: { userId: me.id }, update: {} });
    if (role === 'DRIVER') await tx.driver.upsert({ where: { userId: me.id }, create: { userId: me.id }, update: {} });
    return tx.user.update({ where: { id: me.id }, data: { roles: { push: role } } });
  });
  // `authenticate` reloads roles from the database on every request,
  // so the new role works immediately — no new token needed.
  res.status(201).json({ data: { user: presentUser(user) } });
});
