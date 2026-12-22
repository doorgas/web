import { NextRequest, NextResponse } from 'next/server';
import { asString, readJsonObject } from '@/lib/api-utils';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';
import {
  LICENSE_MESSAGES,
  asHostname,
  invalidateDomainLicense,
  licenseServerNotConfigured,
  verifyLicenseKey,
} from '@/lib/license-server';

const INVALID_LICENSE = 'The license key could not be verified for this domain';

/**
 * Public: activate ("globally verify") a licence key for a domain. Used by
 * /license-setup before anybody can sign in, so it is throttled per client.
 */
export async function POST(request: NextRequest) {
  const limit = rateLimitByIp(request, 'license-setup', 10, 10 * 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const body = await readJsonObject(request);
  const licenseKey = asString(body.licenseKey, 200);
  const domain = asHostname(body.domain);

  if (!licenseKey || !domain) {
    return NextResponse.json(
      { success: false, error: 'License key and domain are required' },
      { status: 400 }
    );
  }

  try {
    const result = await verifyLicenseKey(licenseKey, domain, { activate: true });

    switch (result.outcome) {
      case 'not_configured':
        return licenseServerNotConfigured();
      case 'unreachable':
        return NextResponse.json({ success: false, error: LICENSE_MESSAGES.unreachable }, { status: 502 });
      case 'invalid':
        return NextResponse.json({ success: false, error: INVALID_LICENSE }, { status: 400 });
      default:
        invalidateDomainLicense(domain);
        return NextResponse.json({ success: true, message: 'License activated globally' });
    }
  } catch (error) {
    console.error('[license/setup-global]', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error during license setup' },
      { status: 500 }
    );
  }
}
