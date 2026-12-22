import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { requireUser } from '@/lib/api-auth';
import { asString, readJsonObject } from '@/lib/api-utils';
import { db } from '@/lib/db';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';
import { globalMagicLink } from '@/lib/schema';

/**
 * Tell a signed-in user whether an invitation token is currently usable.
 * Answers with `{ valid }` only, and is throttled so it cannot be used to
 * guess tokens.
 */
export async function POST(req: Request) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  const limit = rateLimit(`magic-link-verify:${auth.user.id}`, 10, 10 * 60_000);
  if (!limit.ok) return tooManyRequests(limit.retryAfterSeconds);

  const body = await readJsonObject(req);
  const token = asString(body.token, 255);
  if (!token) {
    return NextResponse.json({ valid: false }, { status: 400 });
  }

  try {
    const [link] = await db
      .select({ isEnabled: globalMagicLink.isEnabled })
      .from(globalMagicLink)
      .where(eq(globalMagicLink.token, token))
      .limit(1);

    return NextResponse.json({ valid: Boolean(link?.isEnabled) });
  } catch (error) {
    console.error('[magic-link/verify]', error);
    return NextResponse.json({ valid: false }, { status: 500 });
  }
}
