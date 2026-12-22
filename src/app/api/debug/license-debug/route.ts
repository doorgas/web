import { NextRequest, NextResponse } from 'next/server';
import { asString, readJsonObject } from '@/lib/api-utils';
import { debugToolsEnabled, debugToolsDisabledResponse } from '@/lib/debug-tools';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';
import { asHostname, getAdminPanelUrl, isLicenseServerReachable, verifyLicenseKey } from '@/lib/license-server';

/**
 * Step-by-step licence check for the operator. Off unless
 * ENABLE_DEBUG_TOOLS=true, and even then it reports booleans and fixed step
 * texts only: no environment values, upstream answers or stack traces.
 */
export async function POST(request: NextRequest) {
  if (!debugToolsEnabled()) return debugToolsDisabledResponse();

  const limit = rateLimitByIp(request, 'license-debug', 10, 10 * 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const steps: string[] = [];
  const timestamp = new Date().toISOString();

  try {
    const body = await readJsonObject(request);
    const licenseKey = asString(body.licenseKey, 200);
    const domain = asHostname(body.domain);

    if (!licenseKey || !domain) {
      steps.push('❌ Validation failed: Missing or malformed license key or domain');
      return NextResponse.json(
        { timestamp, steps, result: 'FAILED', error: 'Missing license key or domain' },
        { status: 400 }
      );
    }
    steps.push('✅ Input validation passed');

    if (!getAdminPanelUrl()) {
      steps.push('❌ ADMIN_PANEL_URL is not configured');
      return NextResponse.json(
        { timestamp, steps, adminPanelConfigured: false, adminConnection: 'FAILED', result: 'FAILED' },
        { status: 503 }
      );
    }
    steps.push('✅ ADMIN_PANEL_URL is configured');

    steps.push('🔍 Testing admin panel connection...');
    if (!(await isLicenseServerReachable())) {
      steps.push('❌ Admin panel connection failed');
      return NextResponse.json(
        { timestamp, steps, adminPanelConfigured: true, adminConnection: 'FAILED', result: 'FAILED' },
        { status: 502 }
      );
    }
    steps.push('✅ Admin panel connection successful');

    steps.push('🔍 Checking the license key with the admin panel...');
    const check = await verifyLicenseKey(licenseKey, domain);

    if (check.outcome === 'valid') {
      steps.push('✅ All validations passed');
      return NextResponse.json({
        timestamp,
        steps,
        adminPanelConfigured: true,
        adminConnection: 'SUCCESS',
        licenseFound: true,
        result: 'SUCCESS',
      });
    }

    if (check.outcome === 'invalid') {
      steps.push('❌ License validation failed');
      return NextResponse.json({
        timestamp,
        steps,
        adminPanelConfigured: true,
        adminConnection: 'SUCCESS',
        licenseFound: false,
        result: 'FAILED',
        error: check.error,
      });
    }

    steps.push('❌ Admin panel query failed');
    return NextResponse.json(
      { timestamp, steps, adminPanelConfigured: true, adminConnection: 'FAILED', result: 'FAILED' },
      { status: 502 }
    );
  } catch (error) {
    console.error('[debug/license-debug]', error);
    steps.push('❌ Debug endpoint failed');
    return NextResponse.json({ timestamp, steps, result: 'FAILED', error: 'Debug endpoint failed' }, { status: 500 });
  }
}
