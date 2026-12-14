-- AlterTable
ALTER TABLE "rate_limit_notifications" ADD COLUMN     "limitScope" TEXT NOT NULL DEFAULT 'SENDER';
