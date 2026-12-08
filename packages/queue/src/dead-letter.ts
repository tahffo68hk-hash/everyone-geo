import { Queue, type Job } from 'bullmq';
import { z } from 'zod';
import { queueOptions } from './config';

export const DEAD_LETTER_QUEUE = 'dead-letter';
export const DEAD_LETTER_JOB = 'dead-letter';

export const deadLetterSchema = z.object({
  sourceQueue: z.string().min(1),
  sourceJobId: z.string().min(1),
  runId: z.string().optional(),
  publicationId: z.string().optional(),
  errorCode: z.string().min(1),
  attemptsMade: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  reason: z.enum(['attempts_exhausted', 'unrecoverable']),
  failedAt: z.string().min(1),
}).strict();
export type DeadLetterPayload = z.infer<typeof deadLetterSchema>;

export type DeadLetterDecision =
  | { deadLetter: false; reason: 'retry_scheduled' }
  | { deadLetter: true; reason: 'attempts_exhausted' | 'unrecoverable' };

export function classifyFailure(input: {
  attemptsMade: number;
  maxAttempts: number;
  errorName?: string;
}): DeadLetterDecision {
  if (input.errorName === 'UnrecoverableError') return { deadLetter: true, reason: 'unrecoverable' };
  if (input.attemptsMade >= input.maxAttempts) return { deadLetter: true, reason: 'attempts_exhausted' };
  return { deadLetter: false, reason: 'retry_scheduled' };
}

export function deadLetterJobId(sourceQueue: string, sourceJobId: string): string {
  return `dlq-${sourceQueue}-${sourceJobId}`;
}

export function buildDeadLetterPayload(input: {
  sourceQueue: string;
  sourceJobId: string;
  data: unknown;
  attemptsMade: number;
  maxAttempts: number;
  errorMessage: string;
  reason: 'attempts_exhausted' | 'unrecoverable';
  now?: Date;
}): DeadLetterPayload {
  const record = input.data && typeof input.data === 'object' ? input.data as Record<string, unknown> : {};
  return deadLetterSchema.parse({
    sourceQueue: input.sourceQueue,
    sourceJobId: input.sourceJobId,
    ...(typeof record.runId === 'string' ? { runId: record.runId } : {}),
    ...(typeof record.publicationId === 'string' ? { publicationId: record.publicationId } : {}),
    errorCode: input.errorMessage.slice(0, 200) || 'EXECUTION_FAILED',
    attemptsMade: input.attemptsMade,
    maxAttempts: input.maxAttempts,
    reason: input.reason,
    failedAt: (input.now ?? new Date()).toISOString(),
  });
}

export function createDeadLetterQueue(): Queue<DeadLetterPayload> {
  return new Queue<DeadLetterPayload>(DEAD_LETTER_QUEUE, queueOptions());
}

type FailedJob = Pick<Job, 'id' | 'data' | 'attemptsMade'> & { opts?: { attempts?: number } };

/**
 * On BullMQ `failed`: retryable attempts stay on the source queue (backoff already configured).
 * Exhausted or unrecoverable jobs are copied once onto the dead-letter queue.
 * The dead-letter job id is deterministic, so a repeated failed event does not insert a second record.
 */
export function attachDeadLetterHandler(
  worker: { on(event: 'failed', handler: (job: FailedJob | undefined, error: Error) => void): void },
  queue: { add(name: string, data: DeadLetterPayload, opts: { jobId: string; attempts: number; removeOnComplete: { age: number; count: number }; removeOnFail: false }): Promise<unknown> },
  sourceQueue: string,
  log: (line: string) => void = line => console.log(line),
): void {
  worker.on('failed', (job, error) => {
    const attemptsMade = job?.attemptsMade ?? 1;
    const maxAttempts = job?.opts?.attempts ?? 1;
    const decision = classifyFailure({ attemptsMade, maxAttempts, errorName: error.name });
    if (!decision.deadLetter || !job?.id) {
      log(JSON.stringify({
        component: 'worker', event: 'job_retry_scheduled', sourceQueue, jobId: job?.id,
        attempt: attemptsMade, status: 'RETRY', error: error.name,
      }));
      return;
    }
    const payload = buildDeadLetterPayload({
      sourceQueue, sourceJobId: job.id, data: job.data, attemptsMade, maxAttempts,
      errorMessage: error.message || error.name, reason: decision.reason,
    });
    const jobId = deadLetterJobId(sourceQueue, job.id);
    void queue.add(DEAD_LETTER_JOB, payload, {
      jobId, attempts: 1,
      removeOnComplete: { age: 7 * 86400, count: 1000 },
      removeOnFail: false,
    }).then(() => {
      log(JSON.stringify({
        component: 'worker', event: 'dead_letter', sourceQueue, jobId, attempt: attemptsMade,
        status: 'DEAD_LETTER', error: payload.errorCode, reason: decision.reason,
      }));
    }).catch(() => {
      log(JSON.stringify({
        component: 'worker', event: 'dead_letter_enqueue_failed', sourceQueue, jobId,
        status: 'ERROR', error: 'DLQ_UNAVAILABLE',
      }));
    });
  });
}
