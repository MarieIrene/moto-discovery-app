-- Forgot-password flow: OTP codes can now be issued for a password reset.
ALTER TYPE "OtpPurpose" ADD VALUE 'PASSWORD_RESET';

-- Passenger live pickup point, shared only with drivers the passenger
-- recently called or messaged.
ALTER TABLE "passenger_profiles" ADD COLUMN     "lastLocationAt" TIMESTAMP(3),
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "shareLiveLocation" BOOLEAN NOT NULL DEFAULT true;
