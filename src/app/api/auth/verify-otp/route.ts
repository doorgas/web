// app/api/auth/verify-otp/route.ts
import { NextResponse } from 'next/server';
import { readJsonObject } from '@/lib/api-utils';
import { completeVerifiedSignIn } from '@/lib/auth-flow';
import { normalizeIdentifier } from '@/lib/identifiers';
import { otpFailureMessage, verifyLinkToken, verifyOtpCode } from '@/lib/otp';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';

/**
 * Verifying a link changes state (it uses up the link and may create an
 * account), so it is never done on a GET: mail scanners and link previews
 * fetch links automatically and would burn it before the person clicks.
 * The /verify-otp page asks for a confirmation and then POSTs here.
 */
export async function GET() {
  return NextResponse.json(
    { success: false, error: 'Please open the link from your email and confirm the sign-in there.' },
    { status: 405, headers: { Allow: 'POST' } }
  );
}

/**
 * Verify either the token from the emailed link (`{ email, token }`) or the
 * 6-digit code (`{ email, otp }`). On success for an approved account the
 * response contains a single-use `loginToken` for NextAuth.
 */
export async function POST(req: Request) {
  const limited = rateLimitByIp(req, 'otp-verify', 20, 10 * 60 * 1000);
  if (!limited.ok) {
    return tooManyRequests(limited.retryAfterSeconds, 'Too many attempts. Please try again later.');
  }

  const body = await readJsonObject(req);
  const identifier = normalizeIdentifier(body.email);
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const otp = typeof body.otp === 'string' ? body.otp.trim() : '';

  if (!identifier || (!token && !otp)) {
    return NextResponse.json({ error: 'Email and verification code are required' }, { status: 400 });
  }
  if (token ? token.length > 128 : !/^\d{6}$/.test(otp)) {
    return NextResponse.json({ error: 'Invalid verification code. Please try again.' }, { status: 400 });
  }

  try {
    const result = token
      ? await verifyLinkToken(identifier.value, token)
      : await verifyOtpCode(identifier.value, otp);

    if (result !== 'ok') {
      const error = token
        ? 'This verification link is invalid or has expired. Please request a new one.'
        : otpFailureMessage(result);
      return NextResponse.json({ error }, { status: 400 });
    }

    return await completeVerifiedSignIn(identifier, { rawIdentifier: body.email });
  } catch (error) {
    console.error('Verification error:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
