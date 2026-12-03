-- CreateTable
CREATE TABLE "OfficialDocument" (
    "id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "feed" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "companyCode" TEXT,
    "companyName" TEXT,
    "subject" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "text" TEXT,
    "textStatus" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OfficialDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OfficialFeedState" (
    "feed" TEXT NOT NULL,
    "lastPolledAt" TIMESTAMP(3) NOT NULL,
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastAdded" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "OfficialFeedState_pkey" PRIMARY KEY ("feed")
);

-- CreateIndex
CREATE UNIQUE INDEX "OfficialDocument_source_externalId_key" ON "OfficialDocument"("source", "externalId");

-- CreateIndex
CREATE INDEX "OfficialDocument_companyCode_publishedAt_idx" ON "OfficialDocument"("companyCode", "publishedAt");

-- CreateIndex
CREATE INDEX "OfficialDocument_source_publishedAt_idx" ON "OfficialDocument"("source", "publishedAt");
