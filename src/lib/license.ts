/**
 * Browser-side licence helpers.
 *
 * The browser never sees the licence server address and never stores a
 * licence key: it asks this storefront's own /api/license/check-by-domain
 * route, which talks to the licence server (see `license-server.ts`).
 */

export interface DomainLicenseCheck {
  valid: boolean;
  globallyVerified?: boolean;
  /** Only present while the licence still has to be activated (pre-fills /license-setup). */
  licenseKey?: string;
  error?: string;
  /**
   * True when the status could not be determined (network error, time-out,
   * rate limit, licence server unavailable). This is NOT an invalid licence
   * and must never be treated as one.
   */
  indeterminate?: boolean;
}

export interface LicenseValidationResult {
  isValid: boolean;
  error?: string;
  needsSetup?: boolean;
  /** The check could not be completed; callers must not eject the visitor on this. */
  indeterminate?: boolean;
}

const CHECK_TIMEOUT_MS = 10_000;
/** A finished check is reused for this long, so the guards on a page share one request. */
const RESULT_REUSE_MS = 5_000;

// Get current domain
export function getCurrentDomain(): string {
  return typeof window !== 'undefined' ? window.location.hostname : '';
}

type CacheEntry = { settledAt: number | null; promise: Promise<DomainLicenseCheck> };

const checks = new Map<string, CacheEntry>();

async function requestDomainLicense(domain: string): Promise<DomainLicenseCheck> {
  try {
    const response = await fetch('/api/license/check-by-domain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ domain }),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });

    // 429 and 5xx mean "the server could not find out", not "no licence".
    if (response.status === 429 || response.status >= 500) {
      return { valid: false, indeterminate: true, error: 'Unable to verify license right now' };
    }

    const data: unknown = await response.json().catch(() => null);
    if (typeof data !== 'object' || data === null) {
      return { valid: false, indeterminate: true, error: 'Unable to verify license right now' };
    }

    const body = data as Record<string, unknown>;
    const error = typeof body.error === 'string' ? body.error : undefined;

    if (!response.ok) {
      return { valid: false, error: error || 'No license found for this domain' };
    }

    return {
      valid: body.valid === true,
      globallyVerified: body.globallyVerified === true,
      licenseKey: typeof body.licenseKey === 'string' ? body.licenseKey : undefined,
      error,
    };
  } catch {
    // Offline, aborted or timed out.
    return { valid: false, indeterminate: true, error: 'Unable to verify license right now' };
  }
}

/**
 * Licence status of a domain (default: the current one). Concurrent callers
 * share one request, and a finished result is reused for a few seconds.
 * Pass `force` to skip the reuse (an explicit "retry" by the user).
 */
export function checkLicenseByDomain(domain?: string, options: { force?: boolean } = {}): Promise<DomainLicenseCheck> {
  const currentDomain = domain || getCurrentDomain();

  const cached = checks.get(currentDomain);
  if (cached) {
    // A request that is still running is always shared, even by a forced retry.
    if (cached.settledAt === null) return cached.promise;
    if (!options.force && Date.now() - cached.settledAt < RESULT_REUSE_MS) return cached.promise;
  }

  const entry: CacheEntry = { settledAt: null, promise: requestDomainLicense(currentDomain) };
  checks.set(currentDomain, entry);

  entry.promise.then((result) => {
    if (checks.get(currentDomain) !== entry) return;
    if (result.indeterminate) {
      // Do not hold on to "don't know": the next caller should ask again.
      checks.delete(currentDomain);
    } else {
      entry.settledAt = Date.now();
    }
  });

  return entry.promise;
}

/** Forget cached results (after activating a licence). */
export function clearLicenseCheckCache(): void {
  checks.clear();
}

// Main license validation function - ONLY checks admin database by domain
export async function validateLicense(options: { force?: boolean } = {}): Promise<LicenseValidationResult> {
  const domainCheck = await checkLicenseByDomain(undefined, options);

  if (domainCheck.indeterminate) {
    return {
      isValid: false,
      indeterminate: true,
      error: 'Unable to verify license - please try again',
    };
  }

  if (domainCheck.valid && domainCheck.globallyVerified) {
    return { isValid: true };
  }

  if (domainCheck.valid) {
    return {
      isValid: false,
      needsSetup: true,
      error: 'License exists but needs to be activated',
    };
  }

  return {
    isValid: false,
    needsSetup: true,
    error: domainCheck.error || 'No license found for this domain',
  };
}
