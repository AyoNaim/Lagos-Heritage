import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { formatZodFieldErrors } from '../../shared/contracts.ts';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly fields?: Record<string, string>;
  public readonly expose: boolean;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    options?: { fields?: Record<string, string>; expose?: boolean }
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.fields = options?.fields;
    this.expose = options?.expose ?? statusCode < 500;
  }
}

export function attachRequestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = String(req.headers['x-request-id'] || '').trim();
  const reqId = incoming && incoming.length <= 64 ? incoming : `req_${crypto.randomBytes(6).toString('hex')}`;
  req.requestId = reqId;
  res.setHeader('X-Request-Id', reqId);
  next();
}

export function parsePositiveIntId(rawValue: unknown, label = 'record ID'): number {
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError(400, 'INVALID_ID', `Invalid ${label}.`);
  }
  return parsed;
}

export function sendErrorResponse(res: Response, err: unknown, requestId?: string): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: err.expose ? err.message : 'An unexpected institutional error occurred.',
      code: err.code,
      ...(err.fields ? { fields: err.fields } : {}),
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  if (err instanceof ZodError) {
    const formatted = formatZodFieldErrors(err);
    res.status(400).json({
      error: formatted.message,
      code: 'VALIDATION_ERROR',
      fields: formatted.fields,
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  const pgErr = err as { code?: string; detail?: string; constraint?: string; message?: string };
  if (pgErr?.code === '23505') {
    res.status(409).json({
      error: 'A conflicting duplicate record already exists.',
      code: 'CONFLICT_DUPLICATE',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  if (pgErr?.code === '23503') {
    res.status(400).json({
      error: 'Referenced academic, user, or financial record does not exist.',
      code: 'INVALID_REFERENCE',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  if (pgErr?.code === '23502' || pgErr?.code === '23514' || pgErr?.code === '22P02') {
    res.status(400).json({
      error: 'Submitted record violates database format or constraint rules.',
      code: 'DATA_CONSTRAINT_VIOLATION',
      ...(requestId ? { requestId } : {}),
    });
    return;
  }

  console.error(`[API Error][${requestId || 'no-req-id'}]`, err instanceof Error ? err.message : err);
  res.status(500).json({
    error: 'Unable to complete request at this time.',
    code: 'INTERNAL_SERVER_ERROR',
    ...(requestId ? { requestId } : {}),
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    return;
  }
  sendErrorResponse(res, err, req.requestId);
}
