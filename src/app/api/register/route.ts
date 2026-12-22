// app/api/register/route.ts
import { NextResponse } from 'next/server';
import { readJsonObject } from '@/lib/api-utils';
import { completeVerifiedSignIn } from '@/lib/auth-flow';
import { normalizeIdentifier } from '@/lib/identifiers';
import { otpFailureMessage, verifyOtpCode } from '@/lib/otp';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';

/**
 * Verify the 6-digit code that was sent to an email address or phone number,
 * then log the person in (existing, approved account) or create their account.
 *
 * `password` carries the code (the field name is kept for the existing form).
 * On success for an approved account the response contains a single-use
 * `loginToken`, which the browser passes to NextAuth to obtain the session.
 */
export async function POST(req: Request) {
  const limited = rateLimitByIp(req, 'otp-verify', 20, 10 * 60 * 1000);
  if (!limited.ok) {
    return tooManyRequests(limited.retryAfterSeconds, 'Too many attempts. Please try again later.');
  }

  const body = await readJsonObject(req);
  const identifier = normalizeIdentifier(body.email);
  const code = typeof body.password === 'string' ? body.password.trim() : '';

  if (!identifier || !code) {
    return NextResponse.json(
      { error: 'A valid email address or phone number and the verification code are required.' },
      { status: 400 }
    );
  }
  if (!/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: 'Invalid verification code' }, { status: 400 });
  }

  try {
    const result = await verifyOtpCode(identifier.value, code);
    if (result !== 'ok') {
      return NextResponse.json({ error: otpFailureMessage(result) }, { status: 400 });
    }

    return await completeVerifiedSignIn(identifier, {
      rawIdentifier: body.email,
      name: body.name,
      note: body.note,
      magicToken: body.magicToken,
    });
  } catch (error) {
    console.error('Registration error:', error);
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
