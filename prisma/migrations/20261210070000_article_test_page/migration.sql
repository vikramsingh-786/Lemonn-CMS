-- AlterTable
ALTER TABLE "Article" ADD COLUMN     "testPublishedAt" TIMESTAMP(3),
ADD COLUMN     "testSlug" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Article_testSlug_key" ON "Article"("testSlug");
