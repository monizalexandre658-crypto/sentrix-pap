-- Migration: add_email_verification_pin_google_auth
-- Date: 2026-11-01
-- Description: Adds email verification, PIN, and Google OAuth support to User model.
--   - passwordHash becomes optional (NULL allowed) to support Google-only accounts
--   - New columns on User: emailVerified, phone, phoneEmergency, pinHash, googleId, authProvider
--   - New table: EmailVerification (stores hashed 6-digit codes with expiry and attempt tracking)

-- AlterTable: make passwordHash nullable, add new auth columns
ALTER TABLE "User"
  ADD COLUMN "authProvider" TEXT NOT NULL DEFAULT 'email',
  ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "googleId" TEXT,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "phoneEmergency" TEXT,
  ADD COLUMN "pinHash" TEXT,
  ALTER COLUMN "passwordHash" DROP NOT NULL;

-- CreateTable: email verification codes
CREATE TABLE "EmailVerification" (
  "id" SERIAL NOT NULL,
  "userId" INTEGER NOT NULL,
  "codeHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "EmailVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: fast lookup of verifications by user
CREATE INDEX "EmailVerification_userId_idx" ON "EmailVerification"("userId");

-- CreateIndex: enforce unique googleId
CREATE UNIQUE INDEX "User_googleId_key" ON "User"("googleId");

-- AddForeignKey: cascade delete verifications when user is deleted
ALTER TABLE "EmailVerification"
  ADD CONSTRAINT "EmailVerification_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
