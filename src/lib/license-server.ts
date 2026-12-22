import { NextResponse } from 'next/server';

/**
 * Server-side access to the licence server (the admin panel).
 *
 * Only import this file from route handlers / server code. Browser code talks to the
 * /api/license/* routes through `@/lib/license` instead.
 *
 * Nothing in here hands upstream response bodies, headers or error texts to
 * the caller: answers are reduced to booleans and a fixed list of messages.
 */

/** Every request to the licence server is cut off after this long. */
export const LICENSE_SERVER_TIMEOUT_MS = 8000;

export const LICENSE_SERVER_NOT_CONFIGURED = 'Licence server is not configured';

/** The only licence messages that are ever sent to a browser. */
export const LICENSE_MESSAGES = {
  invalidKey: 'Invalid license key',
  expired: 'License has expired',
  suspended: 'License has been suspended',
  domain: 'Domain not authorized for this license',
  inactive: 'Subscription is not active',
  notFound: 'No license found for this domain',
  failed: 'License verification failed',
  unreachable: 'Unable to reach the license server. Please try again later.',
} as const;

/**
 * Licence server this storefront has always shipped with. Used when the
 * deployment does not configure an address, so that existing installations
 * keep working; set ADMIN_PANEL_URL to point somewhere else.
 */
const DEFAULT_ADMIN_PANEL_URL = 'https://flower-delivery-final-admin.vercel.app';

let warnedAboutUrl = false;

/**
 * Base URL of the licence server, without a trailing slash, or null when the
 * configured value is not a usable URL. This is the single place that decides
 * the address: ADMIN_PANEL_URL, then the older NEXT_PUBLIC_ADMIN_PANEL_URL,
 * then the built-in default.
 */
export function getAdminPanelUrl(): string | null {
  const raw = (
    process.env.ADMIN_PANEL_URL ||
    process.env.NEXT_PUBLIC_ADMIN_PANEL_URL ||
    DEFAULT_ADMIN_PANEL_URL
  ).trim();

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;

  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'http:' && !isLoopback && process.env.NODE_ENV === 'production' && !warnedAboutUrl) {
    warnedAboutUrl = true;
    console.warn('[license] ADMIN_PANEL_URL uses plain http: licence keys are sent unencrypted. Use an https:// address.');
  }

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

const HOSTNAME_PATTERN = /^[a-z0-9.-]+$/;

/** A syntactically valid, lower-cased hostname, otherwise null. */
export function asHostname(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const host = value.trim().toLowerCase();
  if (!host || host.length > 253) return null;
  if (!HOSTNAME_PATTERN.test(host)) return null;
  if (host.startsWith('.') || host.startsWith('-') || host.endsWith('-') || host.includes('..')) return null;
  return host;
}

/** 503 answer of the licence routes while the licence server address is unusable. */
export function licenseServerNotConfigured(extra: Record<string, unknown> = {}) {
  return NextResponse.json(
    { success: false, valid: false, error: LICENSE_SERVER_NOT_CONFIGURED, ...extra },
    { status: 503 }
  );
}

/** One time-boxed JSON POST to the licence server. Throws on network errors and time-outs. */
async function postToLicenseServer(baseUrl: string, path: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(LICENSE_SERVER_TIMEOUT_MS),
  });
}

async function readJsonObject(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await response.json();
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Map whatever the licence server said onto the fixed message list. */
function classifyLicenseError(upstreamText: unknown, fallback: string): string {
  const text = typeof upstreamText === 'string' ? upstreamText.toLowerCase() : '';
  if (!text) return fallback;
  if (text.includes('invalid license key') || text.includes('license key not found')) return LICENSE_MESSAGES.invalidKey;
  if (text.includes('expired')) return LICENSE_MESSAGES.expired;
  if (text.includes('suspend')) return LICENSE_MESSAGES.suspended;
  if (text.includes('domain')) return LICENSE_MESSAGES.domain;
  if (text.includes('subscription') || text.includes('inactive') || text.includes('not active')) {
    return LICENSE_MESSAGES.inactive;
  }
  return fallback;
}

/** A status that says "the licence server could not answer", not "the answer is no". */
function isUpstreamFailure(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

// ---------------------------------------------------------------------------
// Single-flight memo
// ---------------------------------------------------------------------------

type MemoEntry<T> = { expiresAt: number; promise: Promise<T> };

const MEMO_MAX_ENTRIES = 200;

/**
 * Route handlers are bundled separately, so the memo tables are kept on
 * globalThis: /api/license/setup-global must be able to drop the entry that
 * /api/license/check-by-domain cached.
 */
const memoStore = globalThis as typeof globalThis & {
  __licenseServerMemo?: Map<string, Map<string, MemoEntry<unknown>>>;
};

function memoTable<T>(name: string): Map<string, MemoEntry<T>> {
  const tables = (memoStore.__licenseServerMemo ??= new Map());
  let table = tables.get(name);
  if (!table) {
    table = new Map();
    tables.set(name, table);
  }
  return table as Map<string, MemoEntry<T>>;
}

/**
 * Share one in-flight request per key and reuse its result for `ttlFor(result)`
 * milliseconds. The table is capped because the key comes from the request.
 */
function memoize<T>(name: string, key: string, load: () => Promise<T>, ttlFor: (value: T) => number): Promise<T> {
  const table = memoTable<T>(name);
  const now = Date.now();

  const cached = table.get(key);
  if (cached && cached.expiresAt > now) return cached.promise;

  if (table.size >= MEMO_MAX_ENTRIES) {
    for (const [entryKey, entry] of table) {
      if (entry.expiresAt <= now) table.delete(entryKey);
    }
    // Still full: drop the oldest entries (a Map iterates in insertion order).
    for (const entryKey of table.keys()) {
      if (table.size < MEMO_MAX_ENTRIES) break;
      table.delete(entryKey);
    }
  }

  const entry: MemoEntry<T> = {
    // Covers the request itself; replaced by the real lifetime once it settles.
    expiresAt: now + LICENSE_SERVER_TIMEOUT_MS + 2000,
    promise: load().then(
      (value) => {
        entry.expiresAt = Date.now() + ttlFor(value);
        return value;
      },
      (error) => {
        if (table.get(key) === entry) table.delete(key);
        throw error;
      }
    ),
  };
  table.set(key, entry);
  return entry.promise;
}

const VALID_TTL_MS = 30_000;
const OTHER_TTL_MS = 5_000;

// ---------------------------------------------------------------------------
// Licence status of a domain
// ---------------------------------------------------------------------------

export type DomainLicense =
  | { outcome: 'ok'; valid: boolean; globallyVerified: boolean; licenseKey: string | null; error: string | null }
  | { outcome: 'not_found' }
  | { outcome: 'unreachable' }
  | { outcome: 'not_configured' };

async function loadDomainLicense(domain: string): Promise<DomainLicense> {
  const baseUrl = getAdminPanelUrl();
  if (!baseUrl) return { outcome: 'not_configured' };

  let response: Response;
  try {
    response = await postToLicenseServer(baseUrl, '/api/saas/check-by-domain', { domain });
  } catch (error) {
    console.error('[license] check-by-domain request failed:', error instanceof Error ? error.name : 'unknown error');
    return { outcome: 'unreachable' };
  }

  if (!response.ok) {
    if (isUpstreamFailure(response.status)) {
      console.error('[license] check-by-domain answered with status', response.status);
      return { outcome: 'unreachable' };
    }
    return { outcome: 'not_found' };
  }

  const data = await readJsonObject(response);
  if (!data) {
    console.error('[license] check-by-domain returned an unreadable answer');
    return { outcome: 'unreachable' };
  }

  const valid = data.valid === true;
  const globallyVerified = data.globallyVerified === true;
  return {
    outcome: 'ok',
    valid,
    globallyVerified,
    // Only needed by the set-up page, and only until the licence is activated.
    licenseKey: valid && !globallyVerified && typeof data.licenseKey === 'string' ? data.licenseKey : null,
    error: valid ? null : classifyLicenseError(data.error, LICENSE_MESSAGES.notFound),
  };
}

/** Licence status of a domain: 30 s reuse for an active licence, 5 s for anything else. */
export function lookupDomainLicense(domain: string): Promise<DomainLicense> {
  return memoize('by-domain', domain, () => loadDomainLicense(domain), (result) =>
    result.outcome === 'ok' && result.valid && result.globallyVerified ? VALID_TTL_MS : OTHER_TTL_MS
  );
}

/** Forget the cached status of a domain (after a successful activation). */
export function invalidateDomainLicense(domain: string): void {
  memoTable('by-domain').delete(domain);
}

// ---------------------------------------------------------------------------
// Registration / subscription status of a domain
// ---------------------------------------------------------------------------

export interface DomainClientStatus {
  status: string | null;
  subscriptionStatus: string | null;
  subscriptionEndDate: string | null;
}

export type DomainRegistration =
  | { outcome: 'ok'; exists: boolean; client: DomainClientStatus | null }
  | { outcome: 'unreachable' }
  | { outcome: 'not_configured' };

const shortText = (value: unknown): string | null =>
  typeof value === 'string' && value.length <= 64 ? value : null;

async function loadDomainRegistration(domain: string): Promise<DomainRegistration> {
  const baseUrl = getAdminPanelUrl();
  if (!baseUrl) return { outcome: 'not_configured' };

  let response: Response;
  try {
    response = await postToLicenseServer(baseUrl, '/api/saas/check-domain', { domain });
  } catch (error) {
    console.error('[license] check-domain request failed:', error instanceof Error ? error.name : 'unknown error');
    return { outcome: 'unreachable' };
  }

  const data = await readJsonObject(response);

  if (!response.ok) {
    // "Not registered" is only believed when the licence server says so itself.
    if (response.status === 404 && data && data.exists === false) {
      return { outcome: 'ok', exists: false, client: null };
    }
    console.error('[license] check-domain answered with status', response.status);
    return { outcome: 'unreachable' };
  }

  if (!data || typeof data.exists !== 'boolean') {
    console.error('[license] check-domain returned an unreadable answer');
    return { outcome: 'unreachable' };
  }

  const client =
    data.exists && typeof data.client === 'object' && data.client !== null && !Array.isArray(data.client)
      ? (data.client as Record<string, unknown>)
      : null;

  return {
    outcome: 'ok',
    exists: data.exists,
    client: client
      ? {
          status: shortText(client.status),
          subscriptionStatus: shortText(client.subscriptionStatus),
          subscriptionEndDate: shortText(client.subscriptionEndDate),
        }
      : null,
  };
}

/** Registration status of a domain, with the same reuse rules as the licence status. */
export function lookupDomainRegistration(domain: string): Promise<DomainRegistration> {
  return memoize('registration', domain, () => loadDomainRegistration(domain), (result) =>
    result.outcome === 'ok' && result.exists ? VALID_TTL_MS : OTHER_TTL_MS
  );
}

// ---------------------------------------------------------------------------
// Licence key verification / activation
// ---------------------------------------------------------------------------

export type LicenseKeyCheck =
  | { outcome: 'valid' }
  | { outcome: 'invalid'; error: string }
  | { outcome: 'unreachable' }
  | { outcome: 'not_configured' };

/**
 * Ask the licence server whether a key is valid for a domain. With
 * `activate`, a valid key is also marked as globally verified.
 * The key is never logged.
 */
export async function verifyLicenseKey(
  licenseKey: string,
  domain: string,
  options: { activate?: boolean } = {}
): Promise<LicenseKeyCheck> {
  const baseUrl = getAdminPanelUrl();
  if (!baseUrl) return { outcome: 'not_configured' };

  let response: Response;
  try {
    response = await postToLicenseServer(baseUrl, '/api/saas/verify-license', {
      licenseKey,
      domain,
      ...(options.activate ? { setGloballyVerified: true } : {}),
    });
  } catch (error) {
    console.error('[license] verify-license request failed:', error instanceof Error ? error.name : 'unknown error');
    return { outcome: 'unreachable' };
  }

  const data = await readJsonObject(response);

  if (!response.ok) {
    if (isUpstreamFailure(response.status)) {
      console.error('[license] verify-license answered with status', response.status);
      return { outcome: 'unreachable' };
    }
    if (response.status === 401) return { outcome: 'invalid', error: LICENSE_MESSAGES.invalidKey };
    if (response.status === 403) {
      return { outcome: 'invalid', error: classifyLicenseError(data?.error, LICENSE_MESSAGES.domain) };
    }
    // Any other 4xx only counts as "no" when the licence server explains itself in JSON.
    if (data && (typeof data.error === 'string' || data.valid === false)) {
      return { outcome: 'invalid', error: classifyLicenseError(data.error, LICENSE_MESSAGES.failed) };
    }
    console.error('[license] verify-license answered with status', response.status);
    return { outcome: 'unreachable' };
  }

  if (!data) {
    console.error('[license] verify-license returned an unreadable answer');
    return { outcome: 'unreachable' };
  }

  if (data.valid === true) return { outcome: 'valid' };
  return { outcome: 'invalid', error: classifyLicenseError(data.error, LICENSE_MESSAGES.failed) };
}

// ---------------------------------------------------------------------------
// Reachability
// ---------------------------------------------------------------------------

const REACHABLE_TTL_MS = 60_000;
const UNREACHABLE_TTL_MS = 10_000;

async function probeLicenseServer(): Promise<boolean> {
  const baseUrl = getAdminPanelUrl();
  if (!baseUrl) return false;

  try {
    const response = await fetch(`${baseUrl}/api/saas/test`, {
      method: 'GET',
      cache: 'no-store',
      signal: AbortSignal.timeout(LICENSE_SERVER_TIMEOUT_MS),
    });
    // Any answer below 500 proves that the server is there and responding.
    return response.status < 500;
  } catch {
    return false;
  }
}

/** Whether the licence server answers at all: one request, reused for 60 s (10 s after a failure). */
export function isLicenseServerReachable(): Promise<boolean> {
  return memoize('reachable', 'probe', probeLicenseServer, (reachable) =>
    reachable ? REACHABLE_TTL_MS : UNREACHABLE_TTL_MS
  );
}
