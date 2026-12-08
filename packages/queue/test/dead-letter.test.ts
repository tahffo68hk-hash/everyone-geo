import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  attachDeadLetterHandler,
  buildDeadLetterPayload,
  classifyFailure,
  deadLetterJobId,
  DEAD_LETTER_QUEUE,
} from '../src/dead-letter';

const runId = '123e4567-e89b-12d3-a456-426614174000';

test('dead-letter queue name is stable', () => {
  assert.equal(DEAD_LETTER_QUEUE, 'dead-letter');
});

test('retryable failures stay off the dead-letter queue', () => {
  assert.deepEqual(classifyFailure({ attemptsMade: 1, maxAttempts: 3, errorName: 'Error' }), {
    deadLetter: false, reason: 'retry_scheduled',
  });
});

test('exhausted attempts and unrecoverable errors are dead letters', () => {
  assert.equal(classifyFailure({ attemptsMade: 3, maxAttempts: 3, errorName: 'Error' }).reason, 'attempts_exhausted');
  assert.equal(classifyFailure({ attemptsMade: 1, maxAttempts: 3, errorName: 'UnrecoverableError' }).reason, 'unrecoverable');
});

test('payload keeps run id and a deterministic job id', () => {
  const payload = buildDeadLetterPayload({
    sourceQueue: 'monitor-runs',
    sourceJobId: `run-${runId}`,
    data: { runId },
    attemptsMade: 3,
    maxAttempts: 3,
    errorMessage: 'MOCK_FAILURE',
    reason: 'attempts_exhausted',
    now: new Date('2026-12-08T00:00:00.000Z'),
  });
  assert.equal(payload.runId, runId);
  assert.equal(payload.publicationId, undefined);
  assert.equal(payload.failedAt, '2026-12-08T00:00:00.000Z');
  assert.equal(deadLetterJobId('monitor-runs', `run-${runId}`), `dlq-monitor-runs-run-${runId}`);
});

test('handler enqueues once for a terminal failure and only logs a retry otherwise', async () => {
  const added: { name: string; jobId: string }[] = [];
  const lines: string[] = [];
  const handlers: ((job: { id?: string; data?: unknown; attemptsMade?: number; opts?: { attempts?: number } } | undefined, error: Error) => void)[] = [];
  attachDeadLetterHandler({
    on(_event, handler) { handlers.push(handler); },
  }, {
    add: async (name, _data, opts) => { added.push({ name, jobId: opts.jobId }); },
  }, 'monitor-runs', line => lines.push(line));

  const retry = new Error('PROVIDER_TIMEOUT');
  handlers[0]?.({ id: 'run-1', data: { runId }, attemptsMade: 1, opts: { attempts: 3 } }, retry);
  assert.equal(added.length, 0);
  assert.match(lines[0] ?? '', /job_retry_scheduled/);

  const fatal = new Error('PROVIDER_AUTH');
  fatal.name = 'UnrecoverableError';
  handlers[0]?.({ id: 'run-1', data: { runId }, attemptsMade: 1, opts: { attempts: 3 } }, fatal);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(added, [{ name: 'dead-letter', jobId: 'dlq-monitor-runs-run-1' }]);
  assert.match(lines[1] ?? '', /dead_letter/);
});
