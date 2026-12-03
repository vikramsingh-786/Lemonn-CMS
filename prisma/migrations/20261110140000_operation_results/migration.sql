-- CreateTable
CREATE TABLE "OperationResult" (
    "key" TEXT NOT NULL,
    "runId" UUID NOT NULL,
    "passId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "uncertain" INTEGER NOT NULL DEFAULT 0,
    "holder" UUID,
    "result" JSONB,
    "usage" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OperationResult_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "OperationResult_runId_stage_provider_passId_idx" ON "OperationResult"("runId", "stage", "provider", "passId");

-- AddForeignKey
ALTER TABLE "OperationResult" ADD CONSTRAINT "OperationResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ResearchRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
