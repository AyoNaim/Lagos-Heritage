import crypto from 'node:crypto';
import type { ResolvedRemitaServerConfig } from './remita-config.ts';

export class RemitaHttpError extends Error {
  readonly statusCode: number;
  readonly isNetworkOrTimeout: boolean;

  constructor(message: string, statusCode = 502, isNetworkOrTimeout = false) {
    super(message);
    this.name = 'RemitaHttpError';
    this.statusCode = statusCode;
    this.isNetworkOrTimeout = isNetworkOrTimeout;
  }
}

export class RemitaClient {
  constructor(private readonly config: ResolvedRemitaServerConfig) {}

  private buildBillingGatewayHeaders(): Record<string, string> {
    if (!this.config.publicKey || !this.config.secretKey) {
      throw new RemitaHttpError(
        'REMITA_MISSING_CREDENTIALS: REMITA_PUBLIC_KEY and REMITA_SECRET_KEY are required on the server.',
        503,
        false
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
    init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const res = await fetch(url, {
        method: init.method,
        headers: init.headers,
        body: init.body,
        signal: controller.signal,
      });

      const rawText = await res.text();
      let parsed: Record<string, unknown> = {};

      // Remita jsonp wrappers can occasionally arrive in legacy endpoints; strip safely if present
      const trimmed = rawText.trim();
      const jsonText = trimmed.startsWith('jsonp(') && trimmed.endsWith(')')
        ? trimmed.slice(6, -1)
        : trimmed;

      try {
        parsed = jsonText ? (JSON.parse(jsonText) as Record<string, unknown>) : {};
      } catch {
        throw new RemitaHttpError(
          `Unexpected non-JSON response from Remita (${res.status}).`,
          res.status || 502,
          false
        );
      }

      if (!res.ok) {
        const remoteMsg = String(parsed.message || parsed.responseMsg || `Remita returned HTTP ${res.status}`);
        throw new RemitaHttpError(remoteMsg, res.status, res.status >= 500);
      }

      return parsed;
    } catch (err) {
      if (err instanceof RemitaHttpError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RemitaHttpError(
          `Remita gateway timed out after ${this.config.timeoutMs}ms.`,
          504,
          true
        );
      }
      throw new RemitaHttpError(
        err instanceof Error ? `Remita network error: ${err.message}` : 'Remita network failure.',
        503,
        true
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async billingGetBillers(): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/billers`;
    return this.requestJson(url, {
      method: 'GET',
      headers: this.buildBillingGatewayHeaders(),
    });
  }

  async billingGetServiceTypes(billerId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/servicetypes/${encodeURIComponent(billerId)}`;
    return this.requestJson(url, {
      method: 'GET',
      headers: this.buildBillingGatewayHeaders(),
    });
  }

  async billingGetCustomFields(serviceTypeId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/servicetypes/${encodeURIComponent(serviceTypeId)}`;
    return this.requestJson(url, {
      method: 'GET',
      headers: this.buildBillingGatewayHeaders(),
    });
  }

  async billingValidateRequest(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/validate`;
    return this.requestJson(url, {
      method: 'POST',
      headers: this.buildBillingGatewayHeaders(),
      body: JSON.stringify(payload),
    });
  }

  async billingGenerateRRR(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/generate`;
    return this.requestJson(url, {
      method: 'POST',
      headers: this.buildBillingGatewayHeaders(),
      body: JSON.stringify(payload),
    });
  }

  async billingGetRRRDetails(rrr: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/rrr/details/${encodeURIComponent(rrr)}`;
    return this.requestJson(url, {
      method: 'GET',
      headers: this.buildBillingGatewayHeaders(),
    });
  }

  async billingPaymentStatus(rrrOrOrderId: string): Promise<Record<string, unknown>> {
    const url = `${this.config.billingBaseUrl}/bgatesvc/billing/payment/status/${encodeURIComponent(rrrOrOrderId)}`;
    return this.requestJson(url, {
      method: 'GET',
      headers: this.buildBillingGatewayHeaders(),
    });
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
      throw new RemitaHttpError('REMITA_PUBLIC_KEY is required for Remita Inline pre_request.', 503, false);
    }
    const url = `${this.config.inlineApiBaseUrl}/pre_request`;
    return this.requestJson(url, {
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
    });
  }

  async connectInitiatePayment(payload: {
    orderId: string;
    amount: string;
    currency: string;
    payerName: string;
    payerEmail: string;
    payerPhone: string;
    description: string;
  }): Promise<Record<string, unknown>> {
    if (!this.config.secretKey) {
      throw new RemitaHttpError('REMITA_SECRET_KEY is required for Connect Gateway initiation.', 503, false);
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      secretKey: this.config.secretKey,
      ...(this.config.publicKey ? { publicKey: this.config.publicKey } : {}),
    };
    const body = JSON.stringify({
      amount: Number(payload.amount),
      currency: payload.currency,
      orderId: payload.orderId,
      transactionId: payload.orderId,
      clientReference: payload.orderId,
      payerName: payload.payerName,
      payerEmail: payload.payerEmail,
      payerPhone: payload.payerPhone,
      description: payload.description,
      narration: payload.description,
    });

    const candidatePaths = ['/payment-engine/payment/initiate', '/payment/initiate'];
    let lastError: unknown = null;
    for (const path of candidatePaths) {
      try {
        return await this.requestJson(`${this.config.connectBaseUrl}${path}`, {
          method: 'POST',
          headers,
          body,
        });
      } catch (err) {
        lastError = err;
        if (err instanceof RemitaHttpError && err.statusCode !== 404 && err.statusCode !== 405) {
          throw err;
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new RemitaHttpError('Connect Gateway initiation endpoint unavailable.', 502, false);
  }

  async inlineVerifyTransaction(transactionId: string): Promise<Record<string, unknown>> {
    if (!this.config.secretKey) {
      throw new RemitaHttpError('REMITA_SECRET_KEY is required for Connect Gateway verification.', 503, false);
    }
    const url = `${this.config.connectBaseUrl}/payment-engine/payment/merchant/verify/${encodeURIComponent(transactionId)}`;
    return this.requestJson(url, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        secretKey: this.config.secretKey,
      },
    });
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
    return this.requestJson(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `remitaConsumerKey=${this.config.merchantId},remitaConsumerToken=${apiHash}`,
      },
      body: JSON.stringify(payload),
    });
  }

  async eChannelStatusCheck(rrr: string): Promise<Record<string, unknown>> {
    const apiHash = crypto
      .createHash('sha512')
      .update(`${rrr}${this.config.apiKey}${this.config.merchantId}`)
      .digest('hex');
    const url = `${this.config.eChannelBaseUrl}/ecomm/${encodeURIComponent(this.config.merchantId)}/${encodeURIComponent(rrr)}/${apiHash}/status.reg`;
    return this.requestJson(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
  }
}
