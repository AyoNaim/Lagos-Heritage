import { RemitaGatewayError } from './remita-errors.ts';
import type {
  RemitaEnvironment,
  RemitaIntegrationProfile,
  RemitaSafeConfigStatus,
} from './remita-types.ts';

export interface ResolvedRemitaServerConfig {
  environment: RemitaEnvironment;
  profile: RemitaIntegrationProfile;
  isProductionNode: boolean;
  billingBaseUrl: string;
  connectBaseUrl: string;
  checkoutApiBaseUrl?: string;
  eChannelBaseUrl: string;
  inlineApiBaseUrl: string;
  inlineScriptUrl: string;
  publicKey: string;
  secretKey: string;
  billerId: string;
  billId: string;
  serviceTypeId: string;
  merchantId: string;
  apiKey: string;
  webhookSecret: string;
  demoSimulationEnabled: boolean;
  timeoutMs: number;
  configError?: string;
}

export function detectRemitaConfigMismatch(cfg: Pick<ResolvedRemitaServerConfig, 'environment' | 'profile' | 'publicKey' | 'secretKey' | 'configError'>): string | null {
  if (cfg.configError) return cfg.configError;

  const isPublicTest = /^pk_test_/i.test(cfg.publicKey);
  const isPublicLive = /^pk_live_/i.test(cfg.publicKey);
  const isSecretTest = /^sk_test_/i.test(cfg.secretKey);
  const isSecretLive = /^sk_live_/i.test(cfg.secretKey);

  if ((isPublicTest && isSecretLive) || (isPublicLive && isSecretTest)) {
    return 'REMITA_PUBLIC_KEY and REMITA_SECRET_KEY belong to different Remita environments (test vs live).';
  }

  if (cfg.environment === 'LIVE' && (isPublicTest || isSecretTest)) {
    return 'Test keys (pk_test_/sk_test_) cannot be used when REMITA_ENVIRONMENT is LIVE.';
  }

  if (cfg.environment === 'DEMO' && (isPublicLive || isSecretLive)) {
    return 'Live keys (pk_live_/sk_live_) cannot be used when REMITA_ENVIRONMENT is DEMO.';
  }

  return null;
}

export function validateRemitaServerConfig(cfg: ResolvedRemitaServerConfig): void {
  const mismatch = detectRemitaConfigMismatch(cfg);
  if (mismatch) {
    throw new RemitaGatewayError('REMITA_CONFIGURATION_ERROR', mismatch, 503);
  }

  if (cfg.profile === 'INLINE_CONNECT') {
    if (!cfg.publicKey || !cfg.secretKey) {
      throw new RemitaGatewayError(
        'REMITA_CONFIGURATION_ERROR',
        'REMITA_PUBLIC_KEY and REMITA_SECRET_KEY must both be configured on the server for Remita payment initiation.',
        503
      );
    }
    return;
  }

  if (cfg.profile === 'BILLING_GATEWAY') {
    if (!cfg.publicKey || !cfg.secretKey) {
      throw new RemitaGatewayError(
        'REMITA_CONFIGURATION_ERROR',
        'REMITA_PUBLIC_KEY and REMITA_SECRET_KEY are required in server environment secrets.',
        503
      );
    }
    if (!cfg.billId && !cfg.serviceTypeId) {
      throw new RemitaGatewayError(
        'REMITA_CONFIGURATION_ERROR',
        'Remita Billing Gateway requires REMITA_BILL_ID or REMITA_SERVICE_TYPE_ID.',
        503
      );
    }
    return;
  }

  if (cfg.profile === 'MERCHANT_ECHANNEL') {
    if (!cfg.merchantId || !cfg.apiKey || !cfg.serviceTypeId) {
      throw new RemitaGatewayError(
        'REMITA_CONFIGURATION_ERROR',
        'REMITA_MERCHANT_ID, REMITA_SERVICE_TYPE_ID, and REMITA_API_KEY are required for Classic E-Channels.',
        503
      );
    }
  }
}

export function resolveRemitaServerConfig(
  schoolAcceptsPartPayment = true
): ResolvedRemitaServerConfig {
  const isProductionNode = process.env.NODE_ENV === 'production';

  const publicKey = (process.env.REMITA_PUBLIC_KEY || '').trim();
  const secretKey = (process.env.REMITA_SECRET_KEY || '').trim();
  const billerId = (process.env.REMITA_BILLER_ID || '').trim();
  const billId = (process.env.REMITA_BILL_ID || '').trim();
  const serviceTypeId = (process.env.REMITA_SERVICE_TYPE_ID || billId || '').trim();
  const merchantId = (process.env.REMITA_MERCHANT_ID || '').trim();
  const apiKey = (process.env.REMITA_API_KEY || '').trim();
  const webhookSecret = (process.env.REMITA_WEBHOOK_SECRET || '').trim();

  const isConnectLiveKey = /^pk_live_/i.test(publicKey) || /^sk_live_/i.test(secretKey);
  const isConnectCheckoutKey = /^pk_(test|live)_/i.test(publicKey);

  const explicitEnv = String(process.env.REMITA_ENVIRONMENT || '').trim().toUpperCase();
  let configError: string | undefined;
  let environment: RemitaEnvironment;

  if (explicitEnv) {
    if (explicitEnv !== 'DEMO' && explicitEnv !== 'LIVE') {
      configError = `Invalid REMITA_ENVIRONMENT "${explicitEnv}". Expected DEMO or LIVE.`;
      environment = 'DEMO';
    } else {
      environment = explicitEnv;
    }
  } else {
    const rawMode = String(process.env.REMITA_MODE || '').trim().toLowerCase();
    environment = rawMode === 'live' || isConnectLiveKey ? 'LIVE' : 'DEMO';
  }

  const rawProfile = String(process.env.REMITA_INTEGRATION_PROFILE || '')
    .trim()
    .toUpperCase();

  let profile: RemitaIntegrationProfile = 'BILLING_GATEWAY';
  if (
    rawProfile === 'BILLING_GATEWAY' ||
    rawProfile === 'INLINE_CONNECT' ||
    rawProfile === 'MERCHANT_ECHANNEL' ||
    rawProfile === 'DEMO_SANDBOX'
  ) {
    profile = rawProfile;
  } else if (merchantId && apiKey && serviceTypeId && !publicKey && !secretKey) {
    profile = 'MERCHANT_ECHANNEL';
  } else if (publicKey && secretKey && !billId && !serviceTypeId) {
    // 2-key Remita integration (Public Key + Secret Key only) uses Remita Checkout / Inline
    profile = 'INLINE_CONNECT';
  } else if ((publicKey || secretKey) && !billId && !serviceTypeId) {
    profile = 'INLINE_CONNECT';
  }

  // Strictly block DEMO_SANDBOX or simulation in LIVE or NODE_ENV=production
  const rawDemoFlag = String(process.env.REMITA_DEMO_SIMULATION || '').trim().toLowerCase() === 'true';
  const demoSimulationEnabled =
    !isProductionNode &&
    environment === 'DEMO' &&
    (rawDemoFlag || profile === 'DEMO_SANDBOX');

  if (profile === 'DEMO_SANDBOX' && (isProductionNode || environment === 'LIVE')) {
    profile = 'BILLING_GATEWAY';
  }

  const billingBaseUrl =
    environment === 'LIVE'
      ? 'https://login.remita.net/remita/exapp/api/v1/send/api'
      : 'https://demo.remita.net/remita/exapp/api/v1/send/api';

  const connectBaseUrl =
    environment === 'LIVE'
      ? 'https://api-remitacenta-login.remita.net/services/connect-gateway/api/v1'
      : 'https://api-demo.systemspecsng.com/services/connect-gateway/api/v1';

  const checkoutApiBaseUrl =
    environment === 'LIVE'
      ? 'https://api-checkout.remita.net/api/v1'
      : 'https://api-checkout.remitademo.net/api/v1';

  const eChannelBaseUrl =
    environment === 'LIVE'
      ? 'https://login.remita.net/remita'
      : 'https://demo.remita.net/remita';

  const inlineApiBaseUrl =
    environment === 'LIVE'
      ? 'https://login.remita.net/payment/v1'
      : 'https://demo.remita.net/payment/v1';

  const inlineScriptUrl = isConnectCheckoutKey
    ? environment === 'LIVE'
      ? 'https://js.remita.net/js/payment-checkout.js'
      : 'https://js.remitademo.net/js/payment-checkout.js'
    : `${inlineApiBaseUrl}/remita-pay-inline.bundle.js`;

  void schoolAcceptsPartPayment;

  return {
    environment,
    profile,
    isProductionNode,
    billingBaseUrl,
    connectBaseUrl,
    checkoutApiBaseUrl,
    eChannelBaseUrl,
    inlineApiBaseUrl,
    inlineScriptUrl,
    publicKey,
    secretKey,
    billerId,
    billId,
    serviceTypeId,
    merchantId,
    apiKey,
    webhookSecret,
    demoSimulationEnabled,
    timeoutMs: 12_000,
    ...(configError ? { configError } : {}),
  };
}

export function getSafeRemitaConfigStatus(
  schoolAcceptsPartPayment = true
): RemitaSafeConfigStatus {
  const cfg = resolveRemitaServerConfig(schoolAcceptsPartPayment);
  const missing: string[] = [];
  const mismatch = detectRemitaConfigMismatch(cfg);
  if (mismatch) {
    missing.push(mismatch);
  }

  if (cfg.profile === 'BILLING_GATEWAY') {
    if (!cfg.publicKey) missing.push('REMITA_PUBLIC_KEY');
    if (!cfg.secretKey) missing.push('REMITA_SECRET_KEY');
    if (!cfg.billId && !cfg.serviceTypeId) {
      missing.push('REMITA_BILL_ID or REMITA_SERVICE_TYPE_ID (school biller onboarding required from Remita)');
    }
  } else if (cfg.profile === 'INLINE_CONNECT') {
    if (!cfg.publicKey) missing.push('REMITA_PUBLIC_KEY');
    if (!cfg.secretKey) missing.push('REMITA_SECRET_KEY');
  } else if (cfg.profile === 'MERCHANT_ECHANNEL') {
    if (!cfg.merchantId) missing.push('REMITA_MERCHANT_ID');
    if (!cfg.apiKey) missing.push('REMITA_API_KEY');
    if (!cfg.serviceTypeId) missing.push('REMITA_SERVICE_TYPE_ID');
  }

  const hasBillerOrService = Boolean(cfg.billId || cfg.serviceTypeId);
  const hasMerchantCreds = Boolean(cfg.merchantId && cfg.apiKey && cfg.serviceTypeId);

  const canGenerateLiveOrDemoGateway =
    !mismatch &&
    ((cfg.profile === 'BILLING_GATEWAY' && Boolean(cfg.publicKey && cfg.secretKey && hasBillerOrService)) ||
      (cfg.profile === 'INLINE_CONNECT' && Boolean(cfg.publicKey && cfg.secretKey)) ||
      (cfg.profile === 'MERCHANT_ECHANNEL' && hasMerchantCreds) ||
      cfg.demoSimulationEnabled);

  // Never expose secretKey, apiKey, webhookSecret, or merchantId to the client
  const publicKeyForInline =
    !mismatch && cfg.profile === 'INLINE_CONNECT' && cfg.publicKey ? cfg.publicKey : null;

  return {
    environment: cfg.environment,
    profile: cfg.profile,
    isProductionNode: cfg.isProductionNode,
    hasPublicKey: Boolean(cfg.publicKey),
    hasSecretKey: Boolean(cfg.secretKey),
    hasBillerId: Boolean(cfg.billerId),
    hasBillOrServiceTypeId: hasBillerOrService,
    hasMerchantEChannelCredentials: hasMerchantCreds,
    hasWebhookSecret: Boolean(cfg.webhookSecret),
    canGenerateRrr: canGenerateLiveOrDemoGateway,
    canSimulateDemo: cfg.demoSimulationEnabled,
    supportsInlineCheckout: Boolean(publicKeyForInline),
    acceptPartPaymentPolicy: Boolean(schoolAcceptsPartPayment),
    missingRequirements: missing,
    publicKeyForInline,
    inlineScriptUrl: publicKeyForInline ? cfg.inlineScriptUrl : null,
  };
}
