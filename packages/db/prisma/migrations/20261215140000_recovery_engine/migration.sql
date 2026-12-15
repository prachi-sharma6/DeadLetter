-- CreateEnum
CREATE TYPE "CommandStatus" AS ENUM ('PENDING', 'LEASED', 'DONE', 'FAILED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "BulkStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "dispatchTrigger" "AttemptTrigger",
ADD COLUMN     "dispatchedAttempt" INTEGER,
ADD COLUMN     "runRecoveryOpId" UUID,
ADD COLUMN     "runStartAttempt" INTEGER;

-- AlterTable
ALTER TABLE "RecoveryOperation" ADD COLUMN     "bulkId" UUID,
ADD COLUMN     "error" TEXT;

-- CreateTable
CREATE TABLE "AgentCommand" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "status" "CommandStatus" NOT NULL DEFAULT 'PENDING',
    "leaseOwner" TEXT,
    "leaseUntil" TIMESTAMPTZ(3),
    "deliveries" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AgentCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BulkOperation" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "kind" "RecoveryKind" NOT NULL,
    "status" "BulkStatus" NOT NULL DEFAULT 'PENDING',
    "jobIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "filter" JSONB,
    "total" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "cursor" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "BulkOperation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentCommand_projectId_status_createdAt_idx" ON "AgentCommand"("projectId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentCommand_status_leaseUntil_idx" ON "AgentCommand"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "AgentCommand_status_expiresAt_idx" ON "AgentCommand"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentCommand_jobId_attemptNumber_key" ON "AgentCommand"("jobId", "attemptNumber");

-- CreateIndex
CREATE INDEX "BulkOperation_projectId_createdAt_idx" ON "BulkOperation"("projectId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "AgentCommand" ADD CONSTRAINT "AgentCommand_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentCommand" ADD CONSTRAINT "AgentCommand_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BulkOperation" ADD CONSTRAINT "BulkOperation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
