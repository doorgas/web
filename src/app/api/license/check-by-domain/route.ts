import { NextRequest, NextResponse } from 'next/server';
import { readJsonObject } from '@/lib/api-utils';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';
import {
  LICENSE_MESSAGES,
  LICENSE_SERVER_NOT_CONFIGURED,
  asHostname,
  lookupDomainLicense,
} from '@/lib/license-server';

/**
 * Public: licence status of a storefront domain. Used by the client licence
 * guards and by /license-setup.
 *
 * Status codes matter to the callers: 200 / 404 are definite answers, while
 * 429 and 5xx mean "could not find out" and must never lock a store out.
 */
export async function POST(request: NextRequest) {
  const limit = rateLimitByIp(request, 'license-check', 120, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const body = await readJsonObject(request);
  const domain = asHostname(body.domain);
  if (!domain) {
    return NextResponse.json({ valid: false, error: 'A valid domain is required' }, { status: 400 });
  }

  try {
    const result = await lookupDomainLicense(domain);

    switch (result.outcome) {
      case 'not_configured':
        return NextResponse.json({ valid: false, error: LICENSE_SERVER_NOT_CONFIGURED }, { status: 503 });
      case 'unreachable':
        return NextResponse.json({ valid: false, error: LICENSE_MESSAGES.unreachable }, { status: 503 });
      case 'not_found':
        return NextResponse.json({ valid: false, error: LICENSE_MESSAGES.notFound }, { status: 404 });
      default:
        return NextResponse.json({
          valid: result.valid,
          globallyVerified: result.globallyVerified,
          // Present only while the licence still has to be activated (pre-fills the set-up form).
          ...(result.licenseKey ? { licenseKey: result.licenseKey } : {}),
          ...(result.error ? { error: result.error } : {}),
        });
    }
  } catch (error) {
    console.error('[license/check-by-domain]', error);
    return NextResponse.json(
      { valid: false, error: 'Internal server error during license verification' },
      { status: 500 }
    );
  }
}
