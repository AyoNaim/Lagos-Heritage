import crypto from 'node:crypto';
import type { ResolvedRemitaServerConfig } from './remita-config.ts';
import {
  createRemitaCorrelationId,
  logRemitaDiagnostic,
  RemitaGatewayError,
  sanitizeRemitaMessage,
} from './remita-errors.ts';
import type { RemitaDiagnosticRecord, RemitaErrorCode } from './remita-types.ts';
import { normalizeNigerianPhoneNumber } from './remita-validation.ts';

export class RemitaHttpError extends RemitaGatewayError {
  constructor(
    message: string,
    statusCode = 502,
    isNetworkOrTimeout = false,
    code: RemitaErrorCode = isNetworkOrTimeout && statusCode === 504
      ? 'REMITA_TIMEOUT'
      : statusCode === 401 || statusCode === 403
        ? 'REMITA_AUTHENTICATION_ERROR'
        : statusCode === 400
          ? 'REMITA_VALIDATION_ERROR'
          : 'REMITA_RRR_GENERATION_FAILED',
    diagnostics?: RemitaDiagnosticRecord
  ) {
    super(code, message, statusCode, {
      isNetworkOrTimeout,
      diagnostics,
      safeClientMessage: message,
    });
    this.name = 'RemitaHttpError';
  }
}

export function classifyRemitaErrorPayload(
  httpStatus: number,
  parsed: Record<string, unknown>,
  fallbackMessage: string
): { code: RemitaErrorCode; statusCode: number; message: string } {
  const remoteStatus = String(parsed.status || parsed.responseCode || '').trim().toUpperCase();
  const remoteMsg = sanitizeRemitaMessage(
    parsed.message || parsed.responseMsg || parsed.statusMessage || fallbackMessage
  );
  const lower = remoteMsg.toLowerCase();

  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    remoteStatus === '05' ||
    remoteStatus === '04' ||
    lower.includes('not authorized') ||
    lower.includes('unauthori') ||
    lower.includes('authentication') ||
    lower.includes('invalid public key') ||
    lower.includes('invalid secret') ||
    lower.includes('invalid key')
  ) {
    return {
      code: 'REMITA_AUTHENTICATION_ERROR',
      statusCode: 502,
      message: `Remita rejected authentication for this merchant configuration (${remoteMsg || `HTTP ${httpStatus}`}). Verify REMITA_PUBLIC_KEY and REMITA_SECRET_KEY are active for the configured environment.`,
    };
  }

  if (
    httpStatus === 400 ||
    lower.includes('invalid phone') ||
    lower.includes('phone number') ||
    lower.includes('invalid email') ||
    lower.includes('invalid amount') ||
    lower.includes('validation') ||
    lower.includes('required')
  ) {
    return {
      code: 'REMITA_VALIDATION_ERROR',
      statusCode: 400,
      message: remoteMsg || 'Remita rejected the submitted customer or payment details.',
    };
  }

  return {
    code: 'REMITA_RRR_GENERATION_FAILED',
    statusCode: httpStatus >= 500 ? 502 : 502,
    message: remoteMsg || fallbackMessage,
  };
}

function parseRemitaResponseText(rawText: string): Record<string, unknown> {
  const trimmed = rawText.trim();
  if (!trimmed) return {};

  // Strip JSONP wrapper if returned by legacy endpoints, e.g. jsonp({...}) or cb({...});
  const jsonpMatch = /^[a-zA-Z_$][\w$]*\(([\s\S]*)\);?$/.exec(trimmed);
  const candidate = jsonpMatch ? jsonpMatch[1].trim() : trimmed;
  const parsed = JSON.parse(candidate) as unknown;

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Remita response JSON root is not an object.');
  }
  return parsed as Record<string, unknown>;
}

function safeEndpointPath(rawUrl: string): string {
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return rawUrl;
  }
}

export class RemitaClient {
  constructor(private readonly config: ResolvedRemitaServerConfig) {}

  private buildBillingGatewayHeaders(): Record<string, string> {
    if (!this.config.publicKey || !this.config.secretKey) {
      throw new RemitaHttpError(
        'REMITA_PUBLIC_KEY and REMITA_SECRET_KEY are required on the server.',
        503,
        false,
        'REMITA_CONFIGURATION_ERROR'
      );
    }
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      publicKey: this.config.publicKey,
      secretKey: this.config.secretKey,
    };
  }

  private async requestJson(
    url: string,
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
    meta?: { productFlow: string; internalTransactionReference?: string }
  ): Promise<Record<string, unknown>> {
    const correlationId = createRemitaCorrelationId();
    const startedAt = Date.now();
    const endpointPath = safeEndpointPath(url);
    const productFlow = meta?.productFlow || this.config.profile;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;
      const rawText = await res.text();
      let parsed: Record<string, unknown> = {};

      try {
        parsed = parseRemitaResponseText(rawText);
      } catch {
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow,
          environment: this.config.environment,
          endpointPath,
          httpStatus: res.status || null,
          durationMs,
          internalTransactionReference: meta?.internalTransactionReference,
          sanitizedResponse: sanitizeRemitaMessage(rawText),
        };
        logRemitaDiagnostic('error', 'unexpected_non_json', diag, 'REMITA_UNEXPECTED_RESPONSE');
        throw new RemitaHttpError(
          `Unexpected non-JSON response from Remita (${res.status || 'no status'}).`,
          502,
          false,
          'REMITA_UNEXPECTED_RESPONSE',
          diag
        );
      }

      if (!res.ok) {
        const classified = classifyRemitaErrorPayload(
          res.status,
          parsed,
          `Remita returned HTTP ${res.status}`
        );
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow,
          environment: this.config.environment,
          endpointPath,
          httpStatus: res.status,
          durationMs,
          internalTransactionReference: meta?.internalTransactionReference,
          sanitizedResponse: sanitizeRemitaMessage(
            parsed.message || parsed.responseMsg || JSON.stringify(parsed)
          ),
        };
        logRemitaDiagnostic('warn', 'upstream_error', diag, classified.code);
        throw new RemitaHttpError(
          classified.message,
          classified.statusCode,
          res.status >= 500,
          classified.code,
          diag
        );
      }

      logRemitaDiagnostic('info', 'request_ok', {
        correlationId,
        productFlow,
        environment: this.config.environment,
        endpointPath,
        httpStatus: res.status,
        durationMs,
        internalTransactionReference: meta?.internalTransactionReference,
      });

      return parsed;
    } catch (err) {
      if (err instanceof RemitaGatewayError) throw err;

      const durationMs = Date.now() - startedAt;
      if (err instanceof Error && err.name === 'AbortError') {
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow,
          environment: this.config.environment,
          endpointPath,
          httpStatus: 504,
          durationMs,
          internalTransactionReference: meta?.internalTransactionReference,
          sanitizedResponse: `Timed out after ${this.config.timeoutMs}ms`,
        };
        logRemitaDiagnostic('error', 'timeout', diag, 'REMITA_TIMEOUT');
        throw new RemitaHttpError(
          `Remita gateway timed out after ${this.config.timeoutMs}ms.`,
          504,
          true,
          'REMITA_TIMEOUT',
          diag
        );
      }

      const networkMsg = sanitizeRemitaMessage(err instanceof Error ? err.message : 'Remita network failure.');
      const diag: RemitaDiagnosticRecord = {
        correlationId,
        productFlow,
        environment: this.config.environment,
        endpointPath,
        httpStatus: null,
        durationMs,
        internalTransactionReference: meta?.internalTransactionReference,
        sanitizedResponse: networkMsg,
      };
      logRemitaDiagnostic('error', 'network_failure', diag, 'REMITA_RRR_GENERATION_FAILED');
      throw new RemitaHttpError(
        `Unable to reach Remita gateway: ${networkMsg}`,
        503,
        true,
        'REMITA_RRR_GENERATION_FAILED',
        diag
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async billingGetBillers(): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/billers`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: this.buildBillingGatewayHeaders(),
      },
      { productFlow: 'BILLING_GATEWAY' }
    );
  }

  async billingGetServiceTypes(billerId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/servicetypes/${encodeURIComponent(billerId)}`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: this.buildBillingGatewayHeaders(),
      },
      { productFlow: 'BILLING_GATEWAY' }
    );
  }

  async billingGetCustomFields(serviceTypeId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/servicetypes/${encodeURIComponent(serviceTypeId)}`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: this.buildBillingGatewayHeaders(),
      },
      { productFlow: 'BILLING_GATEWAY' }
    );
  }

  async billingValidateRequest(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/validate`;
    return this.requestJson(
      url,
      {
        method: 'POST',
        headers: this.buildBillingGatewayHeaders(),
        body: JSON.stringify(payload),
      },
      { productFlow: 'BILLING_GATEWAY' }
    );
  }

  async billingGenerateRRR(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/generate`;
    return this.requestJson(
      url,
      {
        method: 'POST',
        headers: this.buildBillingGatewayHeaders(),
        body: JSON.stringify(payload),
      },
      {
        productFlow: 'BILLING_GATEWAY',
        internalTransactionReference: String(payload.orderId || ''),
      }
    );
  }

  async billingGetRRRDetails(rrr: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/rrr/details/${encodeURIComponent(rrr)}`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: this.buildBillingGatewayHeaders(),
      },
      { productFlow: 'BILLING_GATEWAY' }
    );
  }

  async billingPaymentStatus(rrrOrOrderId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/payment/status/${encodeURIComponent(rrrOrOrderId)}`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: this.buildBillingGatewayHeaders(),
      },
      { productFlow: 'BILLING_GATEWAY', internalTransactionReference: rrrOrOrderId }
    );
  }

  private getCheckoutBaseUrl(): string {
    if (this.config.checkoutApiBaseUrl) {
      return this.config.checkoutApiBaseUrl;
    }
    return this.config.environment === 'LIVE'
      ? 'https://api-checkout.remita.net/api/v1'
      : 'https://api-checkout.remitademo.net/api/v1';
  }

  async checkoutPreRequest(payload: {
    transactionId: string;
    amount: string;
    currency: string;
    firstName: string;
    lastName: string;
    email: string;
    phoneNumber: string;
    narration: string;
  }): Promise<Record<string, unknown>> {
    if (!this.config.publicKey) {
      throw new RemitaHttpError(
        'REMITA_PUBLIC_KEY is required for Remita Checkout pre-request.',
        503,
        false,
        'REMITA_CONFIGURATION_ERROR'
      );
    }

    const normalizedPhone = normalizeNigerianPhoneNumber(payload.phoneNumber);
    const url = `${this.getCheckoutBaseUrl()}/payment/pre`;
    return this.requestJson(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          publicKey: this.config.publicKey,
        },
        body: JSON.stringify({
          useRRR: false,
          firstName: payload.firstName,
          lastName: payload.lastName,
          email: payload.email,
          phoneNumber: normalizedPhone,
          currency: payload.currency || 'NGN',
          narration: payload.narration,
          amount: Number(payload.amount),
          paymentIdentifier: payload.transactionId,
          tokenize: false,
        }),
      },
      {
        productFlow: 'REMITA_CHECKOUT',
        internalTransactionReference: payload.transactionId,
      }
    );
  }

  async checkoutVerifyTransaction(paymentIdentifierOrRrr: string): Promise<Record<string, unknown>> {
    if (!this.config.publicKey) {
      throw new RemitaHttpError(
        'REMITA_PUBLIC_KEY is required for Remita Checkout verification.',
        503,
        false,
        'REMITA_CONFIGURATION_ERROR'
      );
    }
    const correlationId = createRemitaCorrelationId();
    const startedAt = Date.now();
    const url = `${this.getCheckoutBaseUrl()}/payment/verify/${encodeURIComponent(paymentIdentifierOrRrr)}`;
    const endpointPath = safeEndpointPath(url);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          publicKey: this.config.publicKey,
        },
        signal: controller.signal,
      });

      const durationMs = Date.now() - startedAt;
      const rawText = await res.text();
      let parsed: Record<string, unknown> = {};
      try {
        parsed = parseRemitaResponseText(rawText);
      } catch {
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow: 'REMITA_CHECKOUT_VERIFY',
          environment: this.config.environment,
          endpointPath,
          httpStatus: res.status || null,
          durationMs,
          internalTransactionReference: paymentIdentifierOrRrr,
          sanitizedResponse: sanitizeRemitaMessage(rawText),
        };
        logRemitaDiagnostic('error', 'verify_unexpected_non_json', diag, 'REMITA_UNEXPECTED_RESPONSE');
        throw new RemitaHttpError(
          `Unexpected non-JSON response from Remita Checkout verify (${res.status || 'no status'}).`,
          502,
          false,
          'REMITA_UNEXPECTED_RESPONSE',
          diag
        );
      }

      // Before the payer submits a payment channel on Remita Checkout,
      // /payment/verify/{id} returns 400 { status: "99", message: "Invalid Payment Identifier" }.
      // Map that cleanly to a 021 PENDING state rather than failing verification with 400.
      if (res.status === 400 && String(parsed.status || '') === '99') {
        return {
          status: '021',
          message: 'RRR issued and awaiting payment submission on Remita Checkout.',
          data: {
            paymentState: 'PENDING',
            paymentIdentifier: paymentIdentifierOrRrr,
          },
        };
      }

      if (!res.ok) {
        const classified = classifyRemitaErrorPayload(
          res.status,
          parsed,
          `Remita returned HTTP ${res.status}`
        );
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow: 'REMITA_CHECKOUT_VERIFY',
          environment: this.config.environment,
          endpointPath,
          httpStatus: res.status,
          durationMs,
          internalTransactionReference: paymentIdentifierOrRrr,
          sanitizedResponse: classified.message,
        };
        logRemitaDiagnostic('warn', 'verify_upstream_error', diag, classified.code);
        throw new RemitaHttpError(
          classified.message,
          classified.statusCode,
          res.status >= 500,
          classified.code,
          diag
        );
      }

      return parsed;
    } catch (err) {
      if (err instanceof RemitaGatewayError) throw err;
      const durationMs = Date.now() - startedAt;
      if (err instanceof Error && err.name === 'AbortError') {
        const diag: RemitaDiagnosticRecord = {
          correlationId,
          productFlow: 'REMITA_CHECKOUT_VERIFY',
          environment: this.config.environment,
          endpointPath,
          httpStatus: 504,
          durationMs,
          internalTransactionReference: paymentIdentifierOrRrr,
        };
        throw new RemitaHttpError(
          `Remita gateway timed out after ${this.config.timeoutMs}ms.`,
          504,
          true,
          'REMITA_TIMEOUT',
          diag
        );
      }
      throw new RemitaHttpError(
        err instanceof Error ? `Remita network error: ${err.message}` : 'Remita network failure.',
        503,
        true,
        'REMITA_RRR_GENERATION_FAILED'
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async inlinePreRequest(payload: {
    transactionId: string;
    amount: string;
    currency: string;
    firstName: string;
    lastName: string;
    email: string;
    narration: string;
  }): Promise<Record<string, unknown>> {
    if (!this.config.publicKey) {
      throw new RemitaHttpError(
        'REMITA_PUBLIC_KEY is required for Remita Inline pre_request.',
        503,
        false,
        'REMITA_CONFIGURATION_ERROR'
      );
    }
    const url = `${this.config.inlineApiBaseUrl}/pre_request`;
    return this.requestJson(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          publicKey: this.config.publicKey,
          transactionId: payload.transactionId,
        },
        body: JSON.stringify({
          id: payload.transactionId,
          key: this.config.publicKey,
          transactionId: payload.transactionId,
          customerId: payload.email,
          firstName: payload.firstName,
          lastName: payload.lastName,
          email: payload.email,
          amount: payload.amount,
          currency: payload.currency,
          narration: payload.narration,
        }),
      },
      {
        productFlow: 'REMITA_INLINE_V1',
        internalTransactionReference: payload.transactionId,
      }
    );
  }

  async inlineVerifyTransaction(transactionId: string): Promise<Record<string, unknown>> {
    if (!this.config.secretKey) {
      throw new RemitaHttpError(
        'REMITA_SECRET_KEY is required for Remita Inline verification.',
        503,
        false,
        'REMITA_CONFIGURATION_ERROR'
      );
    }
    const url = `${this.config.connectBaseUrl}/payment-engine/payment/merchant/verify/${encodeURIComponent(transactionId)}`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          secretKey: this.config.secretKey,
        },
      },
      {
        productFlow: 'REMITA_INLINE_V1_VERIFY',
        internalTransactionReference: transactionId,
      }
    );
  }

  async eChannelInitPayment(payload: {
    serviceTypeId: string;
    amount: string;
    orderId: string;
    payerName: string;
    payerEmail: string;
    payerPhone: string;
    description: string;
  }): Promise<Record<string, unknown>> {
    const apiHash = crypto
      .createHash('sha512')
      .update(`${this.config.merchantId}${payload.serviceTypeId}${payload.orderId}${payload.amount}${this.config.apiKey}`)
      .digest('hex');

    const url = `${this.config.eChannelBaseUrl}/exapp/api/v1/send/api/echannelsvc/merchant/api/paymentinit`;
    return this.requestJson(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `remitaConsumerKey=${this.config.merchantId},remitaConsumerToken=${apiHash}`,
        },
        body: JSON.stringify(payload),
      },
      {
        productFlow: 'MERCHANT_ECHANNEL',
        internalTransactionReference: payload.orderId,
      }
    );
  }

  async eChannelStatusCheck(rrr: string): Promise<Record<string, unknown>> {
    const apiHash = crypto
      .createHash('sha512')
      .update(`${rrr}${this.config.apiKey}${this.config.merchantId}`)
      .digest('hex');
    const url = `${this.config.eChannelBaseUrl}/ecomm/${encodeURIComponent(this.config.merchantId)}/${encodeURIComponent(rrr)}/${apiHash}/status.reg`;
    return this.requestJson(
      url,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
      {
        productFlow: 'MERCHANT_ECHANNEL_VERIFY',
        internalTransactionReference: rrr,
      }
    );
  }
}
