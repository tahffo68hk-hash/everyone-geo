import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { formatHttpRequestLog } from '@geo/queue';

/** JSON access log. Path only: no query string, no headers, no body. */
export function requestLogMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV === 'test' || process.env.HTTP_ACCESS_LOG === '0') {
    next();
    return;
  }
  const started = Date.now();
  const header = req.headers['x-request-id'];
  const incoming = Array.isArray(header) ? header[0] : header;
  const requestId = incoming && /^[A-Za-z0-9._:-]{1,80}$/.test(incoming) ? incoming : randomUUID();
  res.setHeader('x-request-id', requestId);
  res.on('finish', () => {
    console.log(formatHttpRequestLog({
      requestId,
      method: req.method,
      path: req.path || req.url.split('?')[0] || '/',
      status: res.statusCode,
      durationMs: Date.now() - started,
    }));
  });
  next();
}
