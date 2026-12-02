/**
 * /api/v1/auth/*  — HTTP layer for authentication.
 * Each line reads: METHOD path → [middlewares...] → handler
 */
import { Router, type Request } from 'express';
import { validate } from '../../middleware/validate';
import { authenticate, currentUser } from '../../middleware/auth';
import { authLimiter, otpLimiter } from '../../middleware/rateLimit';
import { prisma } from '../../lib/prisma';
import { AppError } from '../../lib/errors';
import * as auth from './auth.service';
import { rotateRefreshToken, revokeRefreshToken } from './token.service';
import { presentUser } from '../users/user.presenter';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  googleSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  requestOtpSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from './auth.schemas';

const meta = (req: Request) => ({ userAgent: req.get('user-agent'), ip: req.ip });

export const authRouter = Router();

authRouter.post('/register', authLimiter, validate({ body: registerSchema }), async (req, res) => {
  res.status(201).json({ data: await auth.register(req.body) });
});

authRouter.post('/otp/request', otpLimiter, validate({ body: requestOtpSchema }), async (req, res) => {
  res.json({ data: await auth.requestOtp(req.body.identifier, req.body.purpose) });
});

authRouter.post('/otp/verify', authLimiter, validate({ body: verifyOtpSchema }), async (req, res) => {
  const { identifier, purpose, code } = req.body;
  res.json({ data: await auth.verifyOtp(identifier, purpose, code, meta(req)) });
});

authRouter.post('/login', authLimiter, validate({ body: loginSchema }), async (req, res) => {
  res.json({ data: await auth.loginWithPassword(req.body.identifier, req.body.password, meta(req)) });
});

// ---- forgot password: 1) request a code  2) code + new password ----
authRouter.post('/password/forgot', otpLimiter, validate({ body: forgotPasswordSchema }), async (req, res) => {
  res.json({ data: await auth.requestPasswordReset(req.body.identifier) });
});

authRouter.post('/password/reset', authLimiter, validate({ body: resetPasswordSchema }), async (req, res) => {
  const { identifier, code, newPassword } = req.body;
  res.json({ data: await auth.resetPassword(identifier, code, newPassword, meta(req)) });
});

// ---- change password while signed in ----
authRouter.post(
  '/password/change',
  authLimiter,
  authenticate,
  validate({ body: changePasswordSchema }),
  async (req, res) => {
    const { currentPassword, newPassword } = req.body;
    res.json({ data: await auth.changePassword(currentUser(req).id, currentPassword, newPassword, meta(req)) });
  },
);

authRouter.post('/google', authLimiter, validate({ body: googleSchema }), async (req, res) => {
  res.json({ data: await auth.loginWithGoogle(req.body.idToken, meta(req)) });
});

authRouter.post('/refresh', authLimiter, validate({ body: refreshSchema }), async (req, res) => {
  res.json({ data: await rotateRefreshToken(req.body.refreshToken, meta(req)) });
});

authRouter.post('/logout', validate({ body: refreshSchema }), async (req, res) => {
  await revokeRefreshToken(req.body.refreshToken);
  res.status(204).end();
});

authRouter.get('/me', authenticate, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: currentUser(req).id },
    include: { passengerProfile: true, driverProfile: { include: { motorcycle: true } } },
  });
  if (!user) throw AppError.notFound('User');
  res.json({
    data: {
      ...presentUser(user),
      passengerProfile: user.passengerProfile,
      driverProfile: user.driverProfile,
    },
  });
});
