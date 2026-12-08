import { createHash } from 'node:crypto';

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export class InvalidIdempotencyKeyError extends Error {
  constructor() {
    super('INVALID_IDEMPOTENCY_KEY');
    this.name = 'InvalidIdempotencyKeyError';
  }
}

/** Empty header means "no key". Anything else must match the public pattern. */
export function parseIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!key) return undefined;
  if (!KEY_PATTERN.test(key)) throw new InvalidIdempotencyKeyError();
  return key;
}

export type MonitorCreatePayload = {
  projectId: string;
  queryIds: string[];
  engineIds: string[];
};

/** Order of ids does not change the hash. A different set does. */
export function canonicalMonitorPayload(input: MonitorCreatePayload): MonitorCreatePayload {
  return {
    projectId: input.projectId,
    queryIds: [...input.queryIds].sort(),
    engineIds: [...input.engineIds].sort(),
  };
}

export function payloadHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function monitorTaskMetadata(key: string, input: MonitorCreatePayload): { idempotencyKey: string; payloadHash: string } {
  return { idempotencyKey: key, payloadHash: payloadHash(canonicalMonitorPayload(input)) };
}

export function readPayloadHash(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const hash = (metadata as { payloadHash?: unknown }).payloadHash;
  return typeof hash === 'string' ? hash : null;
}

export function decideIdempotentReplay(existingHash: string | null, incomingHash: string): 'replay' | 'conflict' {
  return existingHash === incomingHash ? 'replay' : 'conflict';
}
