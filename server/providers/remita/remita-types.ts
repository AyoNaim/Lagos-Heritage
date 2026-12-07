export type RemitaEnvironment = 'DEMO' | 'LIVE';

export type RemitaIntegrationProfile =
  | 'BILLING_GATEWAY'
  | 'INLINE_CONNECT'
  | 'MERCHANT_ECHANNEL'
  | 'DEMO_SANDBOX';

export type NormalizedRemitaStatus =
  | 'VERIFIED'
  | 'PENDING'
  | 'FAILED'
  | 'EXPIRED'
  | 'VERIFICATION_UNAVAILABLE';

export interface RemitaSafeConfigStatus {
  environment: RemitaEnvironment;
  profile: RemitaIntegrationProfile;
  isProductionNode: boolean;
  hasPublicKey: boolean;
  hasSecretKey: boolean;
  hasBillerId: boolean;
  hasBillOrServiceTypeId: boolean;
  hasMerchantEChannelCredentials: boolean;
  hasWebhookSecret: boolean;
  canGenerateRrr: boolean;
  canSimulateDemo: boolean;
  supportsInlineCheckout: boolean;
  acceptPartPaymentPolicy: boolean;
  missingRequirements: string[];
  publicKeyForInline: string | null;
  inlineScriptUrl: string | null;
}

export interface RemitaGenerateRrrRequest {
  internalTransactionReference: string;
  invoiceNumber: string;
  amountKobo: number;
  currency: 'NGN';
  payerName: string;
  payerEmail: string;
  payerPhone: string;
  description: string;
  billId?: string;
  customFields?: Array<{
    name: string;
    value: string;
    id?: string;
  }>;
}

export interface RemitaGenerateRrrResult {
  ok: boolean;
  rrr: string | null;
  providerTransactionId: string | null;
  checkoutMode: string;
  expiresAt: string;
  message: string;
  rawPayload: Record<string, unknown>;
}

export interface RemitaNormalizedVerificationResult {
  status: NormalizedRemitaStatus;
  rrr: string | null;
  internalTransactionReference: string | null;
  providerTransactionReference: string | null;
  amountVerifiedKobo: number | null;
  currency: string;
  paymentChannel: string;
  paymentDate: string | null;
  gatewayStatusCode: string | null;
  message: string;
  rawPayload: Record<string, unknown>;
}

export interface RemitaBillerSummary {
  billerId: string;
  billerName: string;
  category?: string;
}

export interface RemitaServiceTypeSummary {
  serviceTypeId: string;
  serviceTypeName: string;
  fixedAmount?: number;
  fixedPrice?: boolean;
  acceptPartPayment?: boolean;
  currency?: string;
  customFields?: Array<Record<string, unknown>>;
}
