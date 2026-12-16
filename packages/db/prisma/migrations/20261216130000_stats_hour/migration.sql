-- DropIndex
DROP INDEX "JobStatsMinute_projectId_bucket_idx";

-- CreateTable
CREATE TABLE "JobStatsHour" (
    "projectId" UUID NOT NULL,
    "bucket" TIMESTAMPTZ(3) NOT NULL,
    "queueName" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "created" INTEGER NOT NULL DEFAULT 0,
    "succeeded" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "retried" INTEGER NOT NULL DEFAULT 0,
    "deadLettered" INTEGER NOT NULL DEFAULT 0,
    "durationMsSum" BIGINT NOT NULL DEFAULT 0,
    "durationCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "JobStatsHour_pkey" PRIMARY KEY ("projectId","bucket","queueName","jobType")
);

-- Backfill: hours from the minute rows already recorded
INSERT INTO "JobStatsHour" ("projectId", "bucket", "queueName", "jobType", "created", "succeeded", "failed", "retried",
                            "deadLettered", "durationMsSum", "durationCount")
SELECT "projectId", date_bin('1 hour', "bucket", TIMESTAMPTZ '1970-01-01Z'), "queueName", "jobType", sum("created"), sum("succeeded"), sum("failed"),
       sum("retried"), sum("deadLettered"), sum("durationMsSum"), sum("durationCount")
FROM "JobStatsMinute"
GROUP BY 1, 2, 3, 4;
