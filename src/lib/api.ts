// Session bearer token held strictly in JS memory (never localStorage or sessionStorage)
let memoryToken: string | null = null;

export class ApiError extends Error {
  status: number;
  code?: string;
  missingVars?: string[];
  fields?: Record<string, string>;

  constructor(
    message: string,
    status: number,
    code?: string,
    missingVars?: string[],
    fields?: Record<string, string>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.missingVars = missingVars;
    this.fields = fields;
  }
}

export function setAuthToken(token: string | null) {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export async function apiFetch<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }

  const response = await fetch(url, { ...options, headers });
  const contentType = response.headers.get('content-type') || '';

  if (!response.ok) {
    if (contentType.includes('application/json')) {
      const errJson = (await response.json()) as {
        error?: string;
        code?: string;
        missingVars?: string[];
        fields?: Record<string, string>;
      };
      throw new ApiError(
        errJson.error || `Request failed (${response.status})`,
        response.status,
        errJson.code,
        errJson.missingVars,
        errJson.fields
      );
    }
    throw new ApiError(`Request failed (${response.status})`, response.status);
  }

  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  const textBody = await response.text();
  if (contentType.includes('text/html') || textBody.trim().startsWith('<')) {
    throw new ApiError('Server returned an unexpected HTML response instead of API JSON.', 502, 'INVALID_API_RESPONSE');
  }
  return textBody as unknown as T;
}

export type SignedDownloadResourceType =
  | 'REPORT_CARD'
  | 'RECEIPT'
  | 'INVOICE'
  | 'ADMISSION_FORM'
  | 'ADMISSION_DOC'
  | 'TEACHER_TIMETABLE'
  | 'CLASS_TIMETABLE';

export async function downloadSignedResource(
  resourceType: SignedDownloadResourceType,
  resourceId: number,
  fallbackFilename: string
): Promise<void> {
  const { downloadUrl } = await apiFetch<{ downloadUrl: string }>('/api/payments/signed-downloads', {
    method: 'POST',
    body: JSON.stringify({ resourceType, resourceId }),
  });

  const resp = await fetch(downloadUrl);
  if (!resp.ok) {
    let errMsg = 'Unable to download protected document.';
    try {
      const json = (await resp.json()) as { error?: string };
      if (json.error) errMsg = json.error;
    } catch {
      // ignore non-json error
    }
    throw new Error(errMsg);
  }
  const blob = await resp.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export async function downloadAuthorizedCsv(url: string, filename: string): Promise<void> {
  const headers = new Headers();
  if (memoryToken) headers.set('Authorization', `Bearer ${memoryToken}`);
  const resp = await fetch(url, { headers });
  if (!resp.ok) throw new Error('Unable to export report.');
  const blob = await resp.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

export function formatNaira(amount: number): string {
  return `₦${Number(amount || 0).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}
