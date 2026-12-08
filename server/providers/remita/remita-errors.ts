import crypto from 'node:crypto';
import type { RemitaDiagnosticRecord, RemitaErrorCode } from './remita-types.ts';

export function createRemitaCorrelationId(): string {
  return `rem_${crypto.randomBytes(6).toString('hex')}`;
}

export function sanitizeRemitaMessage(input: unknown): string {
  const raw = typeof input === 'string' ? input : input instanceof Error ? input.message : String(input ?? '');
  return raw
    .replace(/\b(pk|sk)_(test|live)_[A-Za-z0-9_-]+\b/gi, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(remitaConsumerToken\s*=\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/([a-f0-9]{64,128})/gi, '[REDACTED_HASH]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

export class RemitaGatewayError extends Error {
  readonly code: RemitaErrorCode;
  readonly statusCode: number;
  readonly isNetworkOrTimeout: boolean;
  readonly diagnostics?: RemitaDiagnosticRecord;
  readonly safeClientMessage: string;

  constructor(
    code: RemitaErrorCode,
    message: string,
    statusCode = 502,
    options?: {
      isNetworkOrTimeout?: boolean;
      diagnostics?: RemitaDiagnosticRecord;
      safeClientMessage?: string;
    }
  ) {
    const cleanMessage = sanitizeRemitaMessage(message);
    super(`${code}: ${cleanMessage}`);
    this.name = 'RemitaGatewayError';
    this.code = code;
    this.statusCode = statusCode;
    this.isNetworkOrTimeout = Boolean(options?.isNetworkOrTimeout);
    this.diagnostics = options?.diagnostics;
    this.safeClientMessage = sanitizeRemitaMessage(options?.safeClientMessage || cleanMessage);
  }
}

export function logRemitaDiagnostic(
  level: 'info' | 'warn' | 'error',
  event: string,
  diag: RemitaDiagnosticRecord,
  errorCode?: RemitaErrorCode
): void {
  const entry = {
    gateway: 'REMITA',
    event,
    ...(errorCode ? { errorCode } : {}),
    correlationId: diag.correlationId,
    productFlow: diag.productFlow,
    environment: diag.environment,
    endpointPath: diag.endpointPath,
    httpStatus: diag.httpStatus,
    durationMs: diag.durationMs,
    ...(diag.internalTransactionReference
      ? { internalTransactionReference: diag.internalTransactionReference }
      : {}),
    ...(diag.sanitizedResponse ? { sanitizedResponse: sanitizeRemitaMessage(diag.sanitizedResponse) } : {}),
  };

  if (level === 'error') {
    console.error('[Remita Diagnostic]', JSON.stringify(entry));
  } else if (level === 'warn') {
    console.warn('[Remita Diagnostic]', JSON.stringify(entry));
  } else {
    console.info('[Remita Diagnostic]', JSON.stringify(entry));
  }
}
