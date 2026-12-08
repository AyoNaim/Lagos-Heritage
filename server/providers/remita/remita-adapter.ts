import crypto from 'node:crypto';
import {
  getSafeRemitaConfigStatus,
  resolveRemitaServerConfig,
  type ResolvedRemitaServerConfig,
} from './remita-config.ts';
import { RemitaClient, RemitaHttpError } from './remita-client.ts';
import { normalizeRemitaStatusResponse } from './remita-status.ts';
import { validateGenerateRrrPayload, verifyWebhookSignature } from './remita-validation.ts';
import type {
  RemitaBillerSummary,
  RemitaGenerateRrrRequest,
  RemitaGenerateRrrResult,
  RemitaNormalizedVerificationResult,
  RemitaSafeConfigStatus,
  RemitaServiceTypeSummary,
} from './remita-types.ts';

function formatKoboToNairaString(amountKobo: number): string {
  return (amountKobo / 100).toFixed(2);
}

function extractRrrFromRaw(raw: Record<string, unknown> | null | undefined): string {
  if (!raw || typeof raw !== 'object') return '';
  const dataField = raw.data && typeof raw.data === 'object' ? (raw.data as Record<string, unknown>) : null;
  const respData = raw.responseData;
  const respObj =
    Array.isArray(respData) && respData[0] && typeof respData[0] === 'object'
      ? (respData[0] as Record<string, unknown>)
      : respData && typeof respData === 'object' && !Array.isArray(respData)
        ? (respData as Record<string, unknown>)
        : null;

  return String(
    respObj?.RRR ||
      respObj?.rrr ||
      respObj?.rrrNumber ||
      dataField?.RRR ||
      dataField?.rrr ||
      dataField?.rrrNumber ||
      dataField?.RRRNumber ||
      raw.RRR ||
      raw.rrr ||
      raw.rrrNumber ||
      ''
  ).trim();
}

export class RemitaAdapter {
  private readonly overrideConfig?: ResolvedRemitaServerConfig;

  constructor(config?: ResolvedRemitaServerConfig) {
    this.overrideConfig = config;
  }

  private getConfig(schoolAcceptsPartPayment = true): ResolvedRemitaServerConfig {
    return this.overrideConfig || resolveRemitaServerConfig(schoolAcceptsPartPayment);
  }

  private getClient(): RemitaClient {
    return new RemitaClient(this.getConfig());
  }

  getSafeConfig(schoolAcceptsPartPayment = true): RemitaSafeConfigStatus {
    if (this.overrideConfig) {
      return {
        environment: this.overrideConfig.environment,
        profile: this.overrideConfig.profile,
        isProductionNode: this.overrideConfig.isProductionNode,
        hasPublicKey: Boolean(this.overrideConfig.publicKey),
        hasSecretKey: Boolean(this.overrideConfig.secretKey),
        hasBillerId: Boolean(this.overrideConfig.billerId),
        hasBillOrServiceTypeId: Boolean(this.overrideConfig.billId || this.overrideConfig.serviceTypeId),
        hasMerchantEChannelCredentials: Boolean(
          this.overrideConfig.merchantId && this.overrideConfig.apiKey && this.overrideConfig.serviceTypeId
        ),
        hasWebhookSecret: Boolean(this.overrideConfig.webhookSecret),
        canGenerateRrr: true,
        canSimulateDemo: this.overrideConfig.demoSimulationEnabled,
        supportsInlineCheckout:
          this.overrideConfig.profile === 'INLINE_CONNECT' && Boolean(this.overrideConfig.publicKey),
        acceptPartPaymentPolicy: Boolean(schoolAcceptsPartPayment),
        missingRequirements: [],
        publicKeyForInline:
          this.overrideConfig.profile === 'INLINE_CONNECT' ? this.overrideConfig.publicKey || null : null,
        inlineScriptUrl:
          this.overrideConfig.profile === 'INLINE_CONNECT' ? this.overrideConfig.inlineScriptUrl : null,
      };
    }
    return getSafeRemitaConfigStatus(schoolAcceptsPartPayment);
  }

  async generatePaymentReference(
    request: RemitaGenerateRrrRequest
  ): Promise<RemitaGenerateRrrResult> {
    validateGenerateRrrPayload(request);

    const cfg = this.getConfig();
    const client = new RemitaClient(cfg);
    const amountNairaStr = formatKoboToNairaString(request.amountKobo);
    const defaultExpiry = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

    // 1. Billing Gateway Profile (Public Key + Secret Key + School Bill/ServiceType ID)
    if (cfg.profile === 'BILLING_GATEWAY') {
      const effectiveBillId = (request.billId || cfg.billId || cfg.serviceTypeId).trim();

      if ((!cfg.publicKey || !cfg.secretKey || !effectiveBillId) && cfg.demoSimulationEnabled) {
        return this.createDemoSandboxRrr(request, defaultExpiry);
      }

      if (!cfg.publicKey || !cfg.secretKey) {
        throw new Error(
          'REMITA_NOT_CONFIGURED: Missing REMITA_PUBLIC_KEY or REMITA_SECRET_KEY in server environment secrets.'
        );
      }
      if (!effectiveBillId) {
        throw new Error(
          'REMITA_MISSING_BILLER_CONFIG: Your Public Key and Secret Key are configured for Billing Gateway, but Remita Biller onboarding (REMITA_BILL_ID / REMITA_SERVICE_TYPE_ID for school fee collection) is missing. Run Admin -> Finance -> Discover Remita Billers or request biller provisioning from Remita.'
        );
      }

      const payload: Record<string, unknown> = {
        billId: effectiveBillId,
        serviceTypeId: effectiveBillId,
        amount: amountNairaStr,
        orderId: request.internalTransactionReference,
        payerName: request.payerName,
        payerEmail: request.payerEmail,
        payerPhone: request.payerPhone,
        description: request.description,
        currency: request.currency,
        customFields: request.customFields || [
          { name: 'Invoice Number', value: request.invoiceNumber },
        ],
      };

      const raw = await client.billingGenerateRRR(payload);
      const rrr = extractRrrFromRaw(raw);
      if (!rrr) {
        throw new Error(
          `Remita Billing Gateway did not return an RRR (${String(raw.responseMsg || raw.message || 'Unknown error')}).`
        );
      }
      const dataObj =
        raw.responseData && typeof raw.responseData === 'object'
          ? (raw.responseData as Record<string, unknown>)
          : raw;
      return {
        ok: true,
        rrr,
        providerTransactionId: String(dataObj.transactionId || request.internalTransactionReference),
        checkoutMode: `REMITA_BILLING_${cfg.environment}`,
        expiresAt: defaultExpiry,
        message: 'Remita Retrieval Reference (RRR) generated via Billing Gateway.',
        rawPayload: raw,
      };
    }

    // 2. Inline Connect Gateway (Uses Public Key + Secret Key only)
    if (cfg.profile === 'INLINE_CONNECT') {
      if ((!cfg.publicKey || !cfg.secretKey) && cfg.demoSimulationEnabled) {
        return this.createDemoSandboxRrr(request, defaultExpiry);
      }
      if (!cfg.publicKey || !cfg.secretKey) {
        throw new Error(
          'REMITA_NOT_CONFIGURED: Missing REMITA_PUBLIC_KEY or REMITA_SECRET_KEY for Remita Inline Connect.'
        );
      }

      const diagnostics: string[] = [];
      const [firstName = request.payerName, ...restNames] = request.payerName.trim().split(/\s+/);
      const lastName = restNames.join(' ') || 'Parent';
      const isConnectCheckoutKey = /^pk_(test|live)_/i.test(cfg.publicKey);

      const tryCheckoutPre = async (): Promise<RemitaGenerateRrrResult | null> => {
        try {
          const checkoutRaw = await client.checkoutPreRequest({
            transactionId: request.internalTransactionReference,
            amount: amountNairaStr,
            currency: request.currency,
            firstName,
            lastName,
            email: request.payerEmail,
            phoneNumber: request.payerPhone,
            narration: request.description,
          });
          const checkoutRrr = extractRrrFromRaw(checkoutRaw);
          if (checkoutRrr) {
            const dataField =
              checkoutRaw.data && typeof checkoutRaw.data === 'object'
                ? (checkoutRaw.data as Record<string, unknown>)
                : undefined;
            return {
              ok: true,
              rrr: checkoutRrr,
              providerTransactionId: String(
                dataField?.paymentIdentifier || request.internalTransactionReference
              ),
              checkoutMode: `REMITA_CHECKOUT_${cfg.environment}`,
              expiresAt: defaultExpiry,
              message: 'Remita Retrieval Reference (RRR) generated via Remita Checkout.',
              rawPayload: checkoutRaw,
            };
          }
          diagnostics.push(
            `checkoutPre: ${String(checkoutRaw.message || checkoutRaw.responseMsg || 'No RRR returned')}`
          );
        } catch (err) {
          diagnostics.push(`checkoutPre: ${err instanceof Error ? err.message : 'Failed'}`);
        }
        return null;
      };

      const tryInlinePre = async (): Promise<RemitaGenerateRrrResult | null> => {
        try {
          const inlineRaw = await client.inlinePreRequest({
            transactionId: request.internalTransactionReference,
            amount: amountNairaStr,
            currency: request.currency,
            firstName,
            lastName,
            email: request.payerEmail,
            narration: request.description,
          });
          const inlineRrr = extractRrrFromRaw(inlineRaw);
          if (inlineRrr) {
            const respArr = Array.isArray(inlineRaw.responseData)
              ? (inlineRaw.responseData[0] as Record<string, unknown> | undefined)
              : undefined;
            return {
              ok: true,
              rrr: inlineRrr,
              providerTransactionId: String(
                respArr?.sessionId || request.internalTransactionReference
              ),
              checkoutMode: `REMITA_INLINE_${cfg.environment}`,
              expiresAt: defaultExpiry,
              message: 'Remita Retrieval Reference (RRR) generated via Remita Inline.',
              rawPayload: inlineRaw,
            };
          }
          diagnostics.push(
            `inlinePreRequest: ${String(inlineRaw.responseMsg || inlineRaw.message || 'No RRR returned')}`
          );
        } catch (err) {
          diagnostics.push(`inlinePreRequest: ${err instanceof Error ? err.message : 'Failed'}`);
        }
        return null;
      };

      if (isConnectCheckoutKey) {
        const checkoutRes = await tryCheckoutPre();
        if (checkoutRes) return checkoutRes;
      } else {
        const inlineRes = await tryInlinePre();
        if (inlineRes) return inlineRes;
        const checkoutFallback = await tryCheckoutPre();
        if (checkoutFallback) return checkoutFallback;
      }

      // Secondary: Remita Connect Gateway initiation (for pk_*/sk_* Connect Gateway keys)
      try {
        const connectRaw = await client.connectInitiatePayment({
          orderId: request.internalTransactionReference,
          amount: amountNairaStr,
          currency: request.currency,
          payerName: request.payerName,
          payerEmail: request.payerEmail,
          payerPhone: request.payerPhone,
          description: request.description,
        });
        const connectRrr = extractRrrFromRaw(connectRaw);
        if (connectRrr) {
          return {
            ok: true,
            rrr: connectRrr,
            providerTransactionId: String(
              (connectRaw.data as Record<string, unknown> | undefined)?.paymentIdentifier ||
                connectRaw.transactionId ||
                request.internalTransactionReference
            ),
            checkoutMode: `REMITA_CONNECT_${cfg.environment}`,
            expiresAt: defaultExpiry,
            message: 'Remita Retrieval Reference (RRR) generated via Connect Gateway.',
            rawPayload: connectRaw,
          };
        }
        diagnostics.push(
          `connectInitiate: ${String(connectRaw.message || connectRaw.responseMsg || 'No RRR returned')}`
        );
      } catch (err) {
        diagnostics.push(`connectInitiate: ${err instanceof Error ? err.message : 'Failed'}`);
      }

      // 2c. Tertiary: Billing Gateway auto-discovery if merchant biller/serviceType exists without env REMITA_BILL_ID
      try {
        const billersRaw = await client.billingGetBillers();
        const billerList = Array.isArray(billersRaw.responseData)
          ? (billersRaw.responseData as Array<Record<string, unknown>>)
          : Array.isArray(billersRaw.data)
            ? (billersRaw.data as Array<Record<string, unknown>>)
            : [];
        const chosenBillerId =
          cfg.billerId || String(billerList[0]?.billerId || billerList[0]?.id || '').trim();
        if (chosenBillerId) {
          const stRaw = await client.billingGetServiceTypes(chosenBillerId);
          const stList = Array.isArray(stRaw.responseData)
            ? (stRaw.responseData as Array<Record<string, unknown>>)
            : Array.isArray(stRaw.data)
              ? (stRaw.data as Array<Record<string, unknown>>)
              : [];
          const pickedService =
            stList.find((st) => st.fixedPrice !== true) || stList[0];
          const discoveredServiceId = String(
            pickedService?.id || pickedService?.billPaymentProductId || pickedService?.serviceTypeId || ''
          ).trim();
          if (discoveredServiceId) {
            const billRaw = await client.billingGenerateRRR({
              billId: discoveredServiceId,
              serviceTypeId: discoveredServiceId,
              amount: amountNairaStr,
              orderId: request.internalTransactionReference,
              payerName: request.payerName,
              payerEmail: request.payerEmail,
              payerPhone: request.payerPhone,
              description: request.description,
              currency: request.currency,
              customFields: request.customFields || [
                { name: 'Invoice Number', value: request.invoiceNumber },
              ],
            });
            const billRrr = extractRrrFromRaw(billRaw);
            if (billRrr) {
              return {
                ok: true,
                rrr: billRrr,
                providerTransactionId: request.internalTransactionReference,
                checkoutMode: `REMITA_BILLING_${cfg.environment}`,
                expiresAt: defaultExpiry,
                message: 'Remita Retrieval Reference (RRR) generated via Billing Gateway.',
                rawPayload: billRaw,
              };
            }
          }
        }
        diagnostics.push(
          `billingAutoDiscover: ${String(billersRaw.responseMsg || billersRaw.message || 'No service type discovered')}`
        );
      } catch (err) {
        diagnostics.push(`billingAutoDiscover: ${err instanceof Error ? err.message : 'Failed'}`);
      }

      if (cfg.demoSimulationEnabled) {
        return this.createDemoSandboxRrr(request, defaultExpiry);
      }

      throw new Error(
        `REMITA_RRR_GENERATION_FAILED: Remita did not return an RRR for ${cfg.environment} (${diagnostics.join(' | ')}). Ensure REMITA_PUBLIC_KEY and REMITA_SECRET_KEY belong to an active Remita ${cfg.environment} Inline/Connect merchant profile (or set REMITA_BILL_ID / REMITA_SERVICE_TYPE_ID).`
      );
    }

    // 3. Classic Merchant E-Channels
    if (cfg.profile === 'MERCHANT_ECHANNEL') {
      if (
        (!cfg.merchantId || !cfg.apiKey || !cfg.serviceTypeId) &&
        cfg.demoSimulationEnabled
      ) {
        return this.createDemoSandboxRrr(request, defaultExpiry);
      }
      if (!cfg.merchantId || !cfg.apiKey || !cfg.serviceTypeId) {
        throw new Error(
          'REMITA_NOT_CONFIGURED: REMITA_MERCHANT_ID, REMITA_SERVICE_TYPE_ID, and REMITA_API_KEY are required for Classic E-Channels.'
        );
      }
      const raw = await client.eChannelInitPayment({
        serviceTypeId: cfg.serviceTypeId,
        amount: amountNairaStr,
        orderId: request.internalTransactionReference,
        payerName: request.payerName,
        payerEmail: request.payerEmail,
        payerPhone: request.payerPhone,
        description: request.description,
      });
      const rrr = String(raw.RRR || raw.rrr || '').trim();
      if (!rrr) {
        throw new Error(`Remita E-Channel RRR initialization failed (${String(raw.statusMessage || raw.status || 'No RRR')}).`);
      }
      return {
        ok: true,
        rrr,
        providerTransactionId: request.internalTransactionReference,
        checkoutMode: `REMITA_ECHANNEL_${cfg.environment}`,
        expiresAt: defaultExpiry,
        message: 'Remita Retrieval Reference (RRR) generated.',
        rawPayload: raw,
      };
    }

    // 4. Explicit Non-Production Demo Sandbox (Strictly disallowed in LIVE or NODE_ENV=production)
    if (!cfg.demoSimulationEnabled) {
      throw new Error(
        'DEMO_SANDBOX_FORBIDDEN: Simulation mode is strictly disabled in LIVE or production runtime.'
      );
    }
    return this.createDemoSandboxRrr(request, defaultExpiry);
  }

  private createDemoSandboxRrr(
    request: RemitaGenerateRrrRequest,
    expiresAt: string
  ): RemitaGenerateRrrResult {
    const rrr = `34${crypto.randomInt(1000000000, 9999999999)}`;
    return {
      ok: true,
      rrr,
      providerTransactionId: request.internalTransactionReference,
      checkoutMode: 'DEMO_SANDBOX',
      expiresAt,
      message: 'Non-production Demo Sandbox RRR generated for verification testing.',
      rawPayload: {
        sandbox: true,
        rrr,
        orderId: request.internalTransactionReference,
        amountNaira: formatKoboToNairaString(request.amountKobo),
      },
    };
  }

  async retrieveRrrDetails(rrr: string): Promise<RemitaNormalizedVerificationResult> {
    if (!rrr) {
      throw new Error('RRR is required to retrieve payment reference details.');
    }
    const cfg = this.getConfig();
    if (cfg.demoSimulationEnabled && cfg.profile === 'DEMO_SANDBOX') {
      return {
        status: 'PENDING',
        rrr,
        internalTransactionReference: null,
        providerTransactionReference: null,
        amountVerifiedKobo: null,
        currency: 'NGN',
        paymentChannel: 'DEMO_SANDBOX',
        paymentDate: null,
        gatewayStatusCode: '021',
        message: 'Demo sandbox RRR awaiting test confirmation.',
        rawPayload: { rrr, status: '021' },
      };
    }
    try {
      const raw = await this.getClient().billingGetRRRDetails(rrr);
      return normalizeRemitaStatusResponse(raw, { rrr });
    } catch (err) {
      if (err instanceof RemitaHttpError && err.isNetworkOrTimeout) {
        return {
          status: 'VERIFICATION_UNAVAILABLE',
          rrr,
          internalTransactionReference: null,
          providerTransactionReference: null,
          amountVerifiedKobo: null,
          currency: 'NGN',
          paymentChannel: 'REMITA',
          paymentDate: null,
          gatewayStatusCode: String(err.statusCode),
          message: err.message,
          rawPayload: { error: err.message },
        };
      }
      throw err;
    }
  }

  async verifyPaymentStatus(params: {
    rrr?: string | null;
    internalTransactionReference: string;
    expectedAmountKobo: number;
    simulateOutcome?: 'SUCCESS' | 'FAILED' | 'PENDING';
  }): Promise<RemitaNormalizedVerificationResult> {
    const cfg = this.getConfig();
    // 1. Strict guard: Simulated outcomes ONLY permitted in non-production DEMO mode when simulation is enabled
    if (params.simulateOutcome) {
      if (!cfg.demoSimulationEnabled) {
        throw new Error(
          'SIMULATION_FORBIDDEN: Simulated payment outcomes are strictly rejected in LIVE or production environments.'
        );
      }
      const rrr = params.rrr || `34${crypto.randomInt(1000000000, 9999999999)}`;
      if (params.simulateOutcome === 'SUCCESS') {
        return {
          status: 'VERIFIED',
          rrr,
          internalTransactionReference: params.internalTransactionReference,
          providerTransactionReference: `REM-DEMO-${crypto.randomInt(100000, 999999)}`,
          amountVerifiedKobo: params.expectedAmountKobo,
          currency: 'NGN',
          paymentChannel: 'DEMO_SANDBOX_CARD',
          paymentDate: new Date().toISOString(),
          gatewayStatusCode: '00',
          message: 'Payment independently verified in non-production Demo Sandbox.',
          rawPayload: {
            status: '00',
            RRR: rrr,
            orderId: params.internalTransactionReference,
            amount: formatKoboToNairaString(params.expectedAmountKobo),
          },
        };
      }
      if (params.simulateOutcome === 'FAILED') {
        return {
          status: 'FAILED',
          rrr,
          internalTransactionReference: params.internalTransactionReference,
          providerTransactionReference: null,
          amountVerifiedKobo: null,
          currency: 'NGN',
          paymentChannel: 'DEMO_SANDBOX',
          paymentDate: null,
          gatewayStatusCode: '022',
          message: 'Simulated card/bank decline in non-production Demo Sandbox.',
          rawPayload: { status: '022', RRR: rrr, message: 'Transaction Declined' },
        };
      }
      return {
        status: 'PENDING',
        rrr,
        internalTransactionReference: params.internalTransactionReference,
        providerTransactionReference: null,
        amountVerifiedKobo: null,
        currency: 'NGN',
        paymentChannel: 'DEMO_SANDBOX',
        paymentDate: null,
        gatewayStatusCode: '021',
        message: 'Transaction remains pending confirmation in Demo Sandbox.',
        rawPayload: { status: '021', RRR: rrr },
      };
    }

    // 2. Real server-to-server Remita verification
    try {
      const client = new RemitaClient(cfg);
      let raw: Record<string, unknown>;
      if (cfg.profile === 'BILLING_GATEWAY') {
        if (cfg.demoSimulationEnabled && (!cfg.publicKey || !cfg.secretKey)) {
          return normalizeRemitaStatusResponse(
            { status: '021', RRR: params.rrr, orderId: params.internalTransactionReference },
            { rrr: params.rrr, internalRef: params.internalTransactionReference }
          );
        }
        const lookupKey = params.rrr || params.internalTransactionReference;
        raw = await client.billingPaymentStatus(lookupKey);
      } else if (cfg.profile === 'INLINE_CONNECT') {
        const isConnectCheckoutKey = /^pk_(test|live)_/i.test(cfg.publicKey);
        if (isConnectCheckoutKey) {
          try {
            raw = await client.checkoutVerifyTransaction(params.internalTransactionReference);
          } catch (checkoutErr) {
            if (checkoutErr instanceof RemitaHttpError && !checkoutErr.isNetworkOrTimeout) {
              raw = await client.inlineVerifyTransaction(params.internalTransactionReference);
            } else {
              throw checkoutErr;
            }
          }
        } else {
          try {
            raw = await client.inlineVerifyTransaction(params.internalTransactionReference);
          } catch (primaryErr) {
            if (primaryErr instanceof RemitaHttpError && !primaryErr.isNetworkOrTimeout) {
              if (params.rrr && params.rrr !== params.internalTransactionReference) {
                try {
                  raw = await client.inlineVerifyTransaction(params.rrr);
                } catch (rrrErr) {
                  if (rrrErr instanceof RemitaHttpError && !rrrErr.isNetworkOrTimeout) {
                    try {
                      raw = await client.checkoutVerifyTransaction(params.internalTransactionReference);
                    } catch {
                      raw = await client.billingPaymentStatus(params.rrr);
                    }
                  } else {
                    throw rrrErr;
                  }
                }
              } else {
                raw = await client.billingPaymentStatus(params.rrr || params.internalTransactionReference);
              }
            } else {
              throw primaryErr;
            }
          }
        }
      } else if (cfg.profile === 'MERCHANT_ECHANNEL') {
        if (!params.rrr) {
          throw new Error('RRR is required for Remita Classic E-Channels verification.');
        }
        raw = await client.eChannelStatusCheck(params.rrr);
      } else {
        // DEMO_SANDBOX without simulateOutcome remains PENDING (never auto-succeeds!)
        return {
          status: 'PENDING',
          rrr: params.rrr || null,
          internalTransactionReference: params.internalTransactionReference,
          providerTransactionReference: null,
          amountVerifiedKobo: null,
          currency: 'NGN',
          paymentChannel: 'DEMO_SANDBOX',
          paymentDate: null,
          gatewayStatusCode: '021',
          message: 'Awaiting payment confirmation.',
          rawPayload: { status: '021', rrr: params.rrr },
        };
      }

      return normalizeRemitaStatusResponse(raw, {
        rrr: params.rrr,
        internalRef: params.internalTransactionReference,
      });
    } catch (err) {
      if (err instanceof RemitaHttpError && err.isNetworkOrTimeout) {
        return {
          status: 'VERIFICATION_UNAVAILABLE',
          rrr: params.rrr || null,
          internalTransactionReference: params.internalTransactionReference,
          providerTransactionReference: null,
          amountVerifiedKobo: null,
          currency: 'NGN',
          paymentChannel: 'REMITA',
          paymentDate: null,
          gatewayStatusCode: String(err.statusCode),
          message:
            'Unable to reach Remita verification service right now. This transaction has NOT been marked failed and will be retried safely.',
          rawPayload: { networkError: err.message },
        };
      }
      throw err;
    }
  }

  validateWebhook(
    payload: Record<string, unknown>,
    headers: Record<string, string | string[] | undefined>
  ) {
    const cfg = this.getConfig();
    return verifyWebhookSignature(
      payload,
      headers,
      cfg.webhookSecret,
      cfg.demoSimulationEnabled
    );
  }

  async discoverBillers(): Promise<{
    billers: RemitaBillerSummary[];
    rawCount: number;
  }> {
    const raw = await this.getClient().billingGetBillers();
    const list = Array.isArray(raw.responseData)
      ? (raw.responseData as Array<Record<string, unknown>>)
      : Array.isArray(raw.data)
        ? (raw.data as Array<Record<string, unknown>>)
        : [];
    const billers = list.slice(0, 50).map((b) => ({
      billerId: String(b.billerId || b.id || ''),
      billerName: String(b.billerName || b.label || b.name || 'Unnamed Biller'),
      category: b.categoryName ? String(b.categoryName) : undefined,
    }));
    return { billers, rawCount: list.length };
  }

  async discoverServiceTypes(billerId: string): Promise<RemitaServiceTypeSummary[]> {
    const raw = await this.getClient().billingGetServiceTypes(billerId);
    const list = Array.isArray(raw.responseData)
      ? (raw.responseData as Array<Record<string, unknown>>)
      : Array.isArray(raw.data)
        ? (raw.data as Array<Record<string, unknown>>)
        : [];
    return list.map((st) => ({
      serviceTypeId: String(st.id || st.billPaymentProductId || st.serviceTypeId || ''),
      serviceTypeName: String(st.billPaymentProductName || st.name || st.label || 'Service'),
      fixedAmount: st.fixedAmount !== undefined ? Number(st.fixedAmount) : undefined,
      fixedPrice: st.fixedPrice !== undefined ? Boolean(st.fixedPrice) : undefined,
      acceptPartPayment: st.acceptPartPayment !== undefined ? Boolean(st.acceptPartPayment) : undefined,
      currency: st.currency ? String(st.currency) : 'NGN',
    }));
  }

  async inspectServiceCustomFields(serviceTypeId: string): Promise<RemitaServiceTypeSummary> {
    const raw = await this.getClient().billingGetCustomFields(serviceTypeId);
    const data =
      raw.responseData && typeof raw.responseData === 'object'
        ? (raw.responseData as Record<string, unknown>)
        : raw;
    return {
      serviceTypeId,
      serviceTypeName: String(data.billPaymentProductName || data.name || serviceTypeId),
      fixedAmount: data.fixedAmount !== undefined ? Number(data.fixedAmount) : undefined,
      fixedPrice: data.fixedPrice !== undefined ? Boolean(data.fixedPrice) : undefined,
      acceptPartPayment:
        data.acceptPartPayment !== undefined ? Boolean(data.acceptPartPayment) : undefined,
      currency: data.currency ? String(data.currency) : 'NGN',
      customFields: Array.isArray(data.customFields)
        ? (data.customFields as Array<Record<string, unknown>>)
        : [],
    };
  }
}

export const remitaAdapter = new RemitaAdapter();
