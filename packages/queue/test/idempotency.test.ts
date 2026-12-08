import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  canonicalMonitorPayload,
  decideIdempotentReplay,
  InvalidIdempotencyKeyError,
  monitorTaskMetadata,
  parseIdempotencyKey,
  payloadHash,
  readPayloadHash,
} from '../src/idempotency';
import { formatHttpRequestLog } from '../src/observability';

const payload = {
  projectId: '123e4567-e89b-12d3-a456-426614174000',
  queryIds: ['223e4567-e89b-12d3-a456-426614174000', '323e4567-e89b-12d3-a456-426614174000'],
  engineIds: ['423e4567-e89b-12d3-a456-426614174000'],
};

test('idempotency key parser rejects short and exotic keys', () => {
  assert.equal(parseIdempotencyKey(undefined), undefined);
  assert.equal(parseIdempotencyKey('   '), undefined);
  assert.equal(parseIdempotencyKey('monitor-key-1'), 'monitor-key-1');
  assert.throws(() => parseIdempotencyKey('short'), InvalidIdempotencyKeyError);
  assert.throws(() => parseIdempotencyKey('has space!!'), InvalidIdempotencyKeyError);
});

test('monitor payload hash ignores id order and changes with the set', () => {
  const forward = payloadHash(canonicalMonitorPayload(payload));
  const reversed = payloadHash(canonicalMonitorPayload({
    ...payload,
    queryIds: [...payload.queryIds].reverse(),
  }));
  assert.equal(forward, reversed);
  const changed = payloadHash(canonicalMonitorPayload({ ...payload, engineIds: ['523e4567-e89b-12d3-a456-426614174000'] }));
  assert.notEqual(forward, changed);
  const stored = monitorTaskMetadata('monitor-key-1', payload);
  assert.equal(decideIdempotentReplay(readPayloadHash(stored), forward), 'replay');
  assert.equal(decideIdempotentReplay(readPayloadHash(stored), changed), 'conflict');
  assert.equal(decideIdempotentReplay(null, forward), 'conflict');
});

test('http request log is json and does not echo a header value', () => {
  const line = formatHttpRequestLog({
    requestId: 'req-1', method: 'POST', path: '/monitor-tasks', status: 202, durationMs: 12,
  });
  const parsed = JSON.parse(line);
  assert.equal(parsed.component, 'api');
  assert.equal(parsed.event, 'http_request');
  assert.equal(parsed.path, '/monitor-tasks');
  assert.equal(line.includes('Bearer'), false);
  assert.equal(line.includes('?'), false);
});
