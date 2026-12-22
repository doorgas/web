import { NextRequest, NextResponse } from 'next/server';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';
import { getAdminPanelUrl, isLicenseServerReachable, licenseServerNotConfigured } from '@/lib/license-server';

/**
 * Public: can this storefront reach its licence server? Used by
 * /license-setup. One time-boxed request, reused for a minute; the answer is
 * a single boolean with no addresses, headers or upstream content.
 */
export async function GET(request: NextRequest) {
  const limit = rateLimitByIp(request, 'license-connection-test', 20, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  if (!getAdminPanelUrl()) {
    return licenseServerNotConfigured({ summary: { successful: 0, total: 1 } });
  }

  let reachable = false;
  try {
    reachable = await isLicenseServerReachable();
  } catch (error) {
    console.error('[debug/test-license-connection]', error);
  }

  return NextResponse.json({
    success: reachable,
    summary: { successful: reachable ? 1 : 0, total: 1 },
  });
}
