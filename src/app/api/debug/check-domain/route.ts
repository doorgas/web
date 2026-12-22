import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/api-auth';
import { badRequest, readJsonObject, serverError } from '@/lib/api-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';
import {
  LICENSE_MESSAGES,
  asHostname,
  licenseServerNotConfigured,
  lookupDomainRegistration,
} from '@/lib/license-server';

/**
 * Registration / subscription status of a storefront domain, for the domain
 * monitor that runs for signed-in users. Returns the three status fields the
 * monitor reads and nothing else about the client record.
 *
 * 200 is a definite answer; 429 and 5xx mean "could not find out".
 */
export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const limit = rateLimit(`check-domain:${auth.user.id}`, 30, 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const body = await readJsonObject(request);
  const domain = asHostname(body.domain);
  if (!domain) return badRequest('A valid domain is required');

  try {
    const result = await lookupDomainRegistration(domain);

    if (result.outcome === 'not_configured') return licenseServerNotConfigured();
    if (result.outcome === 'unreachable') {
      return NextResponse.json({ success: false, error: LICENSE_MESSAGES.unreachable }, { status: 502 });
    }

    return NextResponse.json({
      success: true,
      result: {
        exists: result.exists,
        domain,
        client: result.client,
      },
    });
  } catch (error) {
    return serverError('debug/check-domain', error);
  }
}
