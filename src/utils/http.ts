export const CONTACT_EMAIL = 'contact@fuvp.org';
export const CONTACT_TURNSTILE_ACTION = 'contact';
export const CONTACT_CATEGORIES = ['Report a problem', 'Volunteer', 'Information', 'Other'] as const;
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number];

export const FIELD_LIMITS = {
  name: 120,
  email: 254,
  message: 5000,
  turnstileToken: 2048,
} as const;

export const UPSTREAM_TIMEOUT_MS = 10_000;

const EMAIL_PATTERN = /^[^\s@,;:"<>()[\]\\\p{Cc}]+@[^\s@,;:"<>()[\]\\\p{Cc}]+\.[^\s@,;:"<>()[\]\\\p{Cc}]{2,}$/u;

/** Validate an email address against length and basic RFC-safe character rules. */
export function isValidEmail(email: string): boolean {
  return email.length <= FIELD_LIMITS.email && EMAIL_PATTERN.test(email);
}

/** Collapse ASCII control characters (including newlines) into single spaces and trim. */
export function sanitizeSingleLine(value: string): string {
  return value.replace(/\p{Cc}+/gu, ' ').trim();
}

/** Build a non-cacheable JSON response for Pages Function endpoints. */
export function jsonResponse(payload: { status: boolean; message?: string }, status = 200): Response {
  return Response.json(payload, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

/** Build a standardized `{ status: false, message }` JSON error response. */
export function errorResponse(message: string, status = 400): Response {
  return jsonResponse({ status: false, message }, status);
}

/** Reject browser requests whose Sec-Fetch-Site or Origin does not match the request origin. */
export function checkSameOrigin(request: Request): Response | null {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) {
    return errorResponse('Cross-origin requests are not allowed.', 403);
  }
  return null;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | null> {
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return null;
    }
  }
  if (!request.body) return '';

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export type ParsedJsonFields = { ok: true; fields: Map<string, string> } | { ok: false; response: Response };

/** Validate same-origin, JSON content-type, and byte limit, then extract string fields. */
export async function readJsonFields(request: Request, maxBytes = 16_384): Promise<ParsedJsonFields> {
  const originError = checkSameOrigin(request);
  if (originError) return { ok: false, response: originError };

  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return { ok: false, response: errorResponse('Unsupported content type.', 415) };
  }

  const rawText = await readBoundedText(request, maxBytes);
  if (rawText === null) {
    return { ok: false, response: errorResponse('Request body is too large.', 413) };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!(parsed instanceof Object) || Array.isArray(parsed)) {
      return { ok: false, response: errorResponse('Invalid request body.', 400) };
    }
    const fields = new Map<string, string>();
    for (const [key, value] of Object.entries(parsed)) {
      if (value !== null && value !== undefined && !(value instanceof Object) && value === String(value)) {
        fields.set(key, String(value));
      }
    }
    return { ok: true, fields };
  } catch {
    return { ok: false, response: errorResponse('Invalid request body.', 400) };
  }
}

export interface UpstreamJsonResult {
  ok: boolean;
  status: number;
  strings: Map<string, string>;
  booleans: Map<string, boolean>;
}

/** Execute a timed upstream fetch and extract top-level string and boolean fields safely. */
export async function fetchJsonFields(url: string, init: RequestInit): Promise<UpstreamJsonResult> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  const strings = new Map<string, string>();
  const booleans = new Map<string, boolean>();
  try {
    const parsed: unknown = await response.json();
    if (parsed instanceof Object && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) {
        if (value !== null && value !== undefined && !(value instanceof Object)) {
          if (value === String(value)) {
            strings.set(key, String(value));
          } else if (value === true || value === false) {
            booleans.set(key, value);
          }
        }
      }
    }
  } catch {
    // Leave field maps empty when an upstream error returns a non-JSON body.
  }
  return { ok: response.ok, status: response.status, strings, booleans };
}
