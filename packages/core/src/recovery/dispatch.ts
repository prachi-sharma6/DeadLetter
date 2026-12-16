import type { Prisma } from '@deadletter/db';
import { addOutboxMessages } from '../outbox';

/** Outbox/BullMQ topics handled by the worker. */
export const ATTEMPT_TOPIC = 'attempt.dispatch';
export const BULK_TOPIC = 'bulk.run';
export const ALERT_TOPIC = 'alert.check';

export type DispatchTrigger = 'INITIAL' | 'AUTO_RETRY' | 'MANUAL_RETRY' | 'REPLAY';

export interface AttemptMessage {
  jobId: string;
  attemptNumber: number;
}

export const attemptDedupeKey = (jobId: string, attemptNumber: number, suffix = '') =>
  `attempt.${jobId}.${attemptNumber}${suffix}`;

/**
 * Plan a DeadLetter-owned attempt: the job columns that mark it as owned (so the retry policy decides its outcome)
 * and an outbox message that hands it to the worker at `at`. Call inside the transaction that holds the job row
 * lock and changes the job's status; the returned columns go into that same update.
 */
export async function scheduleAttempt(
  tx: Prisma.TransactionClient,
  input: {
    jobId: string;
    attemptNumber: number;
    trigger: DispatchTrigger;
    at: Date;
    /** Starts a new run: the policy's attempt budget counts from this attempt. */
    newRun?: { recoveryOpId: string | null };
  },
): Promise<Prisma.JobUpdateManyMutationInput> {
  await addOutboxMessages(tx, [
    {
      topic: ATTEMPT_TOPIC,
      payload: { jobId: input.jobId, attemptNumber: input.attemptNumber } satisfies AttemptMessage,
      dedupeKey: attemptDedupeKey(input.jobId, input.attemptNumber),
      availableAt: input.at,
    },
  ]);
  return {
    dispatchedAttempt: input.attemptNumber,
    dispatchTrigger: input.trigger,
    nextAttemptAt: input.at,
    ...(input.newRun ? { runStartAttempt: input.attemptNumber, runRecoveryOpId: input.newRun.recoveryOpId } : {}),
  };
}

/** Columns that end a DeadLetter-owned run (success, final failure or cancellation). */
export const endRun = {
  dispatchedAttempt: null,
  dispatchTrigger: null,
  runStartAttempt: null,
  runRecoveryOpId: null,
} satisfies Prisma.JobUpdateManyMutationInput;

/** Close the recovery operation that started a run, recording how it ended. */
export async function finishRunOperation(
  tx: Prisma.TransactionClient,
  opId: string | null,
  status: 'SUCCEEDED' | 'FAILED' | 'CANCELLED',
  error?: string,
) {
  if (!opId) return;
  await tx.recoveryOperation.updateMany({
    where: { id: opId, status: { in: ['PENDING', 'RUNNING'] } },
    data: { status, finishedAt: new Date(), ...(error ? { error: error.slice(0, 500) } : {}) },
  });
}

/** Withdraw pull-agent commands for a job that will not run (cancelled, or a pending retry was cancelled). */
export async function cancelOpenCommands(tx: Prisma.TransactionClient, jobId: string) {
  await tx.agentCommand.updateMany({
    where: { jobId, status: { in: ['PENDING', 'LEASED'] } },
    data: { status: 'CANCELLED', leaseUntil: null },
  });
}
