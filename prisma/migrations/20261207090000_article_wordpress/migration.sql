-- AlterTable
ALTER TABLE "Article" ADD COLUMN     "wpLink" TEXT,
ADD COLUMN     "wpPostId" INTEGER,
ADD COLUMN     "wpSentAt" TIMESTAMP(3),
ADD COLUMN     "wpStatus" TEXT;
