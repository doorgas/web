import { NextRequest, NextResponse } from 'next/server';
import { asString, readJsonObject, serverError } from '@/lib/api-utils';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';
import { LICENSE_MESSAGES, asHostname, licenseServerNotConfigured, verifyLicenseKey } from '@/lib/license-server';

/**
 * Public: check a licence key for a domain. Used by /license-setup before
 * anybody can sign in, so it is throttled per client. The answer is a boolean
 * plus one of a fixed list of messages.
 */
export async function POST(request: NextRequest) {
  const limit = rateLimitByIp(request, 'license-verify', 10, 10 * 60_000);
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
    const result = await verifyLicenseKey(licenseKey, domain);

    switch (result.outcome) {
      case 'not_configured':
        return licenseServerNotConfigured();
      case 'unreachable':
        return NextResponse.json({
          success: true,
          result: { valid: false, error: LICENSE_MESSAGES.unreachable },
        });
      case 'invalid':
        return NextResponse.json({ success: true, result: { valid: false, error: result.error } });
      default:
        return NextResponse.json({ success: true, result: { valid: true, error: null } });
    }
  } catch (error) {
    return serverError('debug/verify-license', error);
  }
}
