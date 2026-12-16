-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "slackWebhookEnc" TEXT;

-- CreateIndex
CREATE INDEX "Job_projectId_status_updatedAt_idx" ON "Job"("projectId", "status", "updatedAt" DESC);
