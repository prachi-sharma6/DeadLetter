-- AlterTable
ALTER TABLE "JobEvent" ADD COLUMN     "clientEventId" TEXT;

-- AlterTable
ALTER TABLE "JobPayload" ALTER COLUMN "data" DROP NOT NULL,
ALTER COLUMN "sizeBytes" SET DEFAULT 0,
ALTER COLUMN "sha256" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "JobEvent_projectId_clientEventId_key" ON "JobEvent"("projectId", "clientEventId");
