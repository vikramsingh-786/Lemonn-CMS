-- Provider-call records outlive their run (automatic cleanup deletes old runs), so usage counts
-- and the Tavily monthly budget stay right. The run link becomes null instead of deleting the row.
ALTER TABLE "OperationResult" ALTER COLUMN "runId" DROP NOT NULL;
ALTER TABLE "OperationResult" DROP CONSTRAINT "OperationResult_runId_fkey";
ALTER TABLE "OperationResult" ADD CONSTRAINT "OperationResult_runId_fkey" FOREIGN KEY ("runId") REFERENCES "ResearchRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;
