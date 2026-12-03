-- CreateTable
CREATE TABLE "ScheduledRun" (
    "slot" TEXT NOT NULL,
    "runId" UUID,
    "resumes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduledRun_pkey" PRIMARY KEY ("slot")
);
