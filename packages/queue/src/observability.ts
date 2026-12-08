export type HttpRequestLog = {
  component: 'api';
  event: 'http_request';
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
};

/** JSON access line. Callers must pass the path only, never query strings or headers. */
export function formatHttpRequestLog(input: {
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}): string {
  const record: HttpRequestLog = {
    component: 'api',
    event: 'http_request',
    requestId: input.requestId,
    method: input.method,
    path: input.path,
    status: input.status,
    durationMs: input.durationMs,
  };
  return JSON.stringify(record);
}
