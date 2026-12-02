/**
 * AUTH BUSINESS LOGIC: register, OTP, password login, Google login.
 * (Routes only translate HTTP <-> these functions.)
 */
import bcrypt from 'bcryptjs';
import { OAuth2Client, type TokenPayload } from 'google-auth-library';
import type { Prisma, Role, User } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { issueOtp, consumeOtp } from './otp.service';
import { issueTokenPair, revokeAllForUser, type ClientMeta } from './token.service';
import { presentUser } from '../users/user.presenter';
import type { Identifier, registerSchema } from './auth.schemas';

const BCRYPT_ROUNDS = 12;

const whereIdentifier = (id: Identifier) => (id.kind === 'email' ? { email: id.value } : { phone: id.value });
const channelFor = (id: Identifier) => (id.kind === 'email' ? ('EMAIL' as const) : ('SMS' as const));

function assertActive(user: User) {
  if (user.accountStatus === 'SUSPENDED') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'Your account is suspended. Contact support.');
  }
}

async function signIn(user: User, meta: ClientMeta) {
  assertActive(user);
  const updated = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const tokens = await issueTokenPair(updated, meta);
  return { user: presentUser(updated), tokens };
}

// --------------------------------------------------------------- register --
export async function register(input: z.infer<typeof registerSchema>) {
  const roles: Role[] =
    input.accountType === 'BOTH' ? ['PASSENGER', 'DRIVER'] : [input.accountType as Role];

  const or: Prisma.UserWhereInput[] = [];
  if (input.phone) or.push({ phone: input.phone });
  if (input.email) or.push({ email: input.email });
  const existing = await prisma.user.findFirst({ where: { OR: or } });
  if (existing) throw AppError.conflict('An account with this phone or e-mail already exists');

  const passwordHash = input.password ? await bcrypt.hash(input.password, BCRYPT_ROUNDS) : null;

  // Transaction: the user AND their profiles are created together, or not at all.
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { fullName: input.fullName, phone: input.phone, email: input.email, passwordHash, roles },
    });
    if (roles.includes('PASSENGER')) await tx.passengerProfile.create({ data: { userId: u.id } });
    if (roles.includes('DRIVER')) await tx.driver.create({ data: { userId: u.id } });
    return u;
  });

  // Send a verification code to the phone (preferred) or e-mail
  const target: Identifier = user.phone ? { kind: 'phone', value: user.phone } : { kind: 'email', value: user.email! };
  await issueOtp(target.value, channelFor(target), 'VERIFY_CONTACT');

  return { user: presentUser(user), otpSentTo: target.kind, next: 'POST /api/v1/auth/otp/verify' };
}

// --------------------------------------------------------------------- OTP --
export async function requestOtp(identifier: Identifier, purpose: 'VERIFY_CONTACT' | 'LOGIN') {
  const user = await prisma.user.findFirst({ where: whereIdentifier(identifier) });
  // We answer the same way whether the account exists or not, so attackers
  // can't use this endpoint to discover who is registered.
  if (user && user.accountStatus === 'ACTIVE') {
    await issueOtp(identifier.value, channelFor(identifier), purpose);
  }
  return { message: 'If this account exists, a code has been sent.' };
}

export async function verifyOtp(
  identifier: Identifier,
  purpose: 'VERIFY_CONTACT' | 'LOGIN',
  code: string,
  meta: ClientMeta,
) {
  const user = await prisma.user.findFirst({ where: whereIdentifier(identifier) });
  if (!user) throw new AppError(400, 'OTP_INVALID', 'Incorrect code');

  await consumeOtp(identifier.value, purpose, code);

  // Receiving the code proves the person owns this phone / inbox.
  const verified = await prisma.user.update({
    where: { id: user.id },
    data: identifier.kind === 'phone' ? { phoneVerified: true } : { emailVerified: true },
  });
  return signIn(verified, meta);
}

// ---------------------------------------------------------------- password --
export async function loginWithPassword(identifier: Identifier, password: string, meta: ClientMeta) {
  const user = await prisma.user.findFirst({ where: whereIdentifier(identifier) });
  // Same error for "no such user" and "wrong password" (no account enumeration)
  const ok = user?.passwordHash ? await bcrypt.compare(password, user.passwordHash) : false;
  if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong phone/e-mail or password');

  if (!user.phoneVerified && !user.emailVerified) {
    throw new AppError(403, 'CONTACT_NOT_VERIFIED', 'Verify your phone or e-mail with the code we sent first');
  }
  return signIn(user, meta);
}

// --------------------------------------------------------- forgot password --
/**
 * Step 1: send a PASSWORD_RESET code. Same neutral answer whether or not the
 * account exists (no account enumeration).
 */
export async function requestPasswordReset(identifier: Identifier) {
  const user = await prisma.user.findFirst({ where: whereIdentifier(identifier) });
  if (user && user.accountStatus === 'ACTIVE') {
    await issueOtp(identifier.value, channelFor(identifier), 'PASSWORD_RESET');
  }
  return { message: 'If this account exists, a reset code has been sent.' };
}

/**
 * Step 2: check the code, set the new password, and sign out EVERY existing
 * session (whoever knew the old password is kicked out). The caller is then
 * signed in with a fresh token pair.
 */
export async function resetPassword(identifier: Identifier, code: string, newPassword: string, meta: ClientMeta) {
  const user = await prisma.user.findFirst({ where: whereIdentifier(identifier) });
  if (!user) throw new AppError(400, 'OTP_INVALID', 'Incorrect code');
  assertActive(user);

  await consumeOtp(identifier.value, 'PASSWORD_RESET', code);

  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  const updated = await prisma.$transaction(async (tx) => {
    await revokeAllForUser(user.id, tx);
    return tx.user.update({
      where: { id: user.id },
      // receiving the code also proves they own this phone / inbox
      data: { passwordHash, ...(identifier.kind === 'phone' ? { phoneVerified: true } : { emailVerified: true }) },
    });
  });
  return signIn(updated, meta);
}

/**
 * Signed-in password change. If the account already has a password, the
 * current one must be given. All other sessions are signed out.
 */
export async function changePassword(
  userId: string,
  currentPassword: string | undefined,
  newPassword: string,
  meta: ClientMeta,
) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.passwordHash) {
    const ok = currentPassword ? await bcrypt.compare(currentPassword, user.passwordHash) : false;
    if (!ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect');
  }
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  const updated = await prisma.$transaction(async (tx) => {
    await revokeAllForUser(user.id, tx);
    return tx.user.update({ where: { id: user.id }, data: { passwordHash } });
  });
  // a new pair keeps THIS device signed in
  const tokens = await issueTokenPair(updated, meta);
  return { user: presentUser(updated), tokens };
}

// ------------------------------------------------------------------ Google --
const googleClient = new OAuth2Client();

export async function loginWithGoogle(idToken: string, meta: ClientMeta) {
  if (!env.GOOGLE_CLIENT_ID) throw new AppError(501, 'NOT_CONFIGURED', 'Google sign-in is not configured');

  // Google signs the token; this call checks the signature and that it was
  // issued for OUR app (audience). We never trust a token we didn't verify.
  let payload: TokenPayload | undefined;
  try {
    const ticket = await googleClient.verifyIdToken({ idToken, audience: env.GOOGLE_CLIENT_ID });
    payload = ticket.getPayload();
  } catch {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google sign-in failed');
  }
  if (!payload?.sub || !payload.email || !payload.email_verified) {
    throw new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google account e-mail is not verified');
  }
  const email = payload.email.toLowerCase();
  const googleId = payload.sub;
  const fullName = payload.name ?? email.split('@')[0];

  let user = await prisma.user.findFirst({ where: { OR: [{ googleId }, { email }] } });
  if (!user) {
    user = await prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { fullName, email, emailVerified: true, googleId, roles: ['PASSENGER'] },
      });
      await tx.passengerProfile.create({ data: { userId: u.id } });
      return u;
    });
  } else if (!user.googleId) {
    // Link Google to an existing account with the same verified e-mail
    user = await prisma.user.update({ where: { id: user.id }, data: { googleId, emailVerified: true } });
  }
  return signIn(user, meta);
}
