import { NextResponse } from 'next/server';
import { readJsonObject } from '@/lib/api-utils';
import { findAccount } from '@/lib/auth-flow';
import { sendTextEmail } from '@/lib/email';
import { normalizeEmail } from '@/lib/identifiers';
import { consumeBudget, issueOtp, revokeOtp } from '@/lib/otp';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';

const HOUR_MS = 60 * 60 * 1000;

function waitMessage(seconds: number): string {
  if (seconds <= 90) return `Please wait ${seconds} seconds before requesting another code.`;
  return `Too many codes requested. Please try again in about ${Math.ceil(seconds / 60)} minutes.`;
}

/**
 * Send a sign-in / registration code to an email address.
 *
 * Public by necessity (people are not signed in yet), so it is limited per
 * client address, per recipient (cool-down and hourly cap, stored in the
 * database) and by a global hourly cap. The subject and text are fixed: this
 * endpoint cannot be used to send arbitrary mail.
 */
export async function POST(req: Request) {
  const limited = rateLimitByIp(req, 'otp-email', 10, 10 * 60 * 1000);
  if (!limited.ok) {
    return tooManyRequests(limited.retryAfterSeconds, 'Too many verification codes requested. Please try again later.');
  }

  const body = await readJsonObject(req);
  const email = normalizeEmail(body.to);
  if (!email) {
    return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 });
  }

  try {
    const issued = await issueOtp(email);
    if (!issued.ok) {
      if (issued.reason === 'cooldown') {
        // The code sent a moment ago is still valid: let the form go on to the code step.
        return NextResponse.json(
          { success: false, error: waitMessage(issued.retryAfterSeconds), codeAlreadySent: true },
          { status: 429, headers: { 'Retry-After': String(issued.retryAfterSeconds) } }
        );
      }
      return tooManyRequests(issued.retryAfterSeconds, waitMessage(issued.retryAfterSeconds));
    }

    const maxPerHour = Number.parseInt(process.env.EMAIL_OTP_MAX_PER_HOUR ?? '', 10) || 300;
    // Existing customers and first-time recipients are counted separately, so a
    // flood of made-up recipients cannot stop existing customers from signing in.
    const known = (await findAccount({ kind: 'email', value: email }, body.to)).kind !== 'none';
    const budget = await consumeBudget(`otp-email-global:${known ? 'known' : 'new'}`, maxPerHour, HOUR_MS);
    if (!budget.ok) {
      await revokeOtp(email);
      console.warn('Hourly limit for verification emails reached');
      return tooManyRequests(600, 'We cannot send verification emails right now. Please try again later.');
    }

    const baseUrl = (process.env.NEXTAUTH_URL || '').replace(/\/+$/, '');
    const linkText = baseUrl
      ? `

You can also verify your email by clicking the link below:
${baseUrl}/verify-otp?email=${encodeURIComponent(email)}&token=${encodeURIComponent(issued.linkToken)}`
      : '';

    const emailMessage = `Your verification code is: ${issued.code}${linkText}

This code${linkText ? ' and link' : ''} will expire in 15 minutes.

If you didn't request this verification, please ignore this email.`;

    try {
      await sendTextEmail(email, 'Your Verification Code', emailMessage);
    } catch (error) {
      // Nothing was delivered: do not leave a code (and its resend cool-down) behind.
      await revokeOtp(email).catch(() => {});
      console.error('Email sending error:', error);
      return NextResponse.json({ error: 'Failed to send email' }, { status: 500 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Verification email error:', error);
    return NextResponse.json({ error: 'Failed to send email' }, { status: 500 });
  }
}
