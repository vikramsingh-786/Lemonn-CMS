-- CreateTable
CREATE TABLE "SeenStory" (
    "url" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "runId" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SeenStory_pkey" PRIMARY KEY ("url")
);

-- CreateIndex
CREATE INDEX "SeenStory_titleKey_idx" ON "SeenStory"("titleKey");

-- CreateIndex
CREATE INDEX "SeenStory_seenAt_idx" ON "SeenStory"("seenAt");
