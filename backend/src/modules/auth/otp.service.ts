/**
 * ONE-TIME PASSWORDS (6-digit codes sent by SMS or e-mail).
 *
 * Security choices:
 *  - the code is stored HASHED (a database leak doesn't reveal codes)
 *  - it expires after OTP_TTL_MINUTES
 *  - max OTP_MAX_ATTEMPTS wrong guesses, then the code is dead
 *  - requesting a new code cancels the old one
 *  - at most one code per 30 seconds per phone/e-mail
 */
import type { OtpChannel, OtpPurpose } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';
import { randomOtp, safeEqual, sha256 } from '../../lib/crypto';
import { delivery } from '../../services/delivery';

const hashCode = (target: string, code: string) => sha256(`${target}:${code}:${env.JWT_REFRESH_SECRET}`);

export async function issueOtp(target: string, channel: OtpChannel, purpose: OtpPurpose) {
  const latest = await prisma.otpCode.findFirst({
    where: { target, purpose },
    orderBy: { createdAt: 'desc' },
  });
  if (latest && Date.now() - latest.createdAt.getTime() < 30_000 && !env.isTest) {
    throw AppError.tooMany('Please wait 30 seconds before requesting another code');
  }

  const code = env.OTP_DEV_CODE ?? randomOtp();

  await prisma.$transaction([
    // cancel older unused codes
    prisma.otpCode.updateMany({
      where: { target, purpose, consumedAt: null },
      data: { consumedAt: new Date() },
    }),
    prisma.otpCode.create({
      data: {
        target,
        channel,
        purpose,
        codeHash: hashCode(target, code),
        expiresAt: new Date(Date.now() + env.OTP_TTL_MINUTES * 60_000),
      },
    }),
  ]);

  const text = `Your Moto Discovery code is ${code}. It expires in ${env.OTP_TTL_MINUTES} minutes. Never share it.`;
  if (channel === 'SMS') await delivery.sendSms(target, text);
  else await delivery.sendEmail(target, 'Your Moto Discovery code', text);
}

export async function consumeOtp(target: string, purpose: OtpPurpose, code: string) {
  const otp = await prisma.otpCode.findFirst({
    where: { target, purpose, consumedAt: null },
    orderBy: { createdAt: 'desc' },
  });
  if (!otp || otp.expiresAt < new Date()) {
    throw new AppError(400, 'OTP_EXPIRED', 'This code has expired. Request a new one.');
  }
  if (otp.attempts >= env.OTP_MAX_ATTEMPTS) {
    throw new AppError(400, 'OTP_LOCKED', 'Too many wrong attempts. Request a new code.');
  }
  if (!safeEqual(otp.codeHash, hashCode(target, code))) {
    await prisma.otpCode.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    throw new AppError(400, 'OTP_INVALID', 'Incorrect code');
  }
  await prisma.otpCode.update({ where: { id: otp.id }, data: { consumedAt: new Date() } });
}
