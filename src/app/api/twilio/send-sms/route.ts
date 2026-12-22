import { NextRequest, NextResponse } from 'next/server';
import twilio from 'twilio';
import { readJsonObject } from '@/lib/api-utils';
import { findAccount } from '@/lib/auth-flow';
import { normalizePhone } from '@/lib/identifiers';
import { consumeBudget, issueOtp, revokeOtp } from '@/lib/otp';
import { rateLimitByIp, tooManyRequests } from '@/lib/rate-limit';

const HOUR_MS = 60 * 60 * 1000;
const DEFAULT_FROM_NUMBER = '+12154349254';

function waitMessage(seconds: number): string {
  if (seconds <= 90) return `Please wait ${seconds} seconds before requesting another code.`;
  return `Too many codes requested. Please try again in about ${Math.ceil(seconds / 60)} minutes.`;
}

/**
 * SMS_ALLOWED_COUNTRY_CODES is an optional comma-separated list of calling
 * codes (for example "1,46"). When set, codes are only texted to numbers in
 * those countries, which shuts out premium-rate destinations abroad.
 */
function countryAllowed(e164: string): boolean {
  const allowed = (process.env.SMS_ALLOWED_COUNTRY_CODES ?? '')
    .split(',')
    .map((code) => code.replace(/\D/g, ''))
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.some((code) => e164.startsWith(`+${code}`));
}

/**
 * Text a sign-in / registration code to a phone number.
 *
 * Public by necessity, and every message costs money, so it is limited per
 * client address, per phone number (cool-down and hourly cap, stored in the
 * database) and by a global hourly budget (SMS_MAX_PER_HOUR, default 120).
 * The message text is fixed.
 */
export async function POST(request: NextRequest) {
  const limited = rateLimitByIp(request, 'otp-sms', 5, 10 * 60 * 1000);
  if (!limited.ok) {
    return tooManyRequests(limited.retryAfterSeconds, 'Too many verification codes requested. Please try again later.');
  }

  const body = await readJsonObject(request);
  const phone = normalizePhone(body.to);
  if (!phone) {
    return NextResponse.json(
      { error: 'Please enter a valid phone number including the country code.' },
      { status: 400 }
    );
  }

  if (!countryAllowed(phone)) {
    return NextResponse.json(
      { error: 'Text messages cannot be sent to this country. Please use your email address instead.' },
      { status: 400 }
    );
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_PHONE_NUMBER || DEFAULT_FROM_NUMBER;
  if (!accountSid || !authToken) {
    console.error('Twilio credentials are missing from environment variables');
    return NextResponse.json(
      { error: 'Text message verification is not available. Please use your email address instead.' },
      { status: 503 }
    );
  }

  try {
    const issued = await issueOtp(phone);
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

    const maxPerHour = Number.parseInt(process.env.SMS_MAX_PER_HOUR ?? '', 10) || 120;
    // Existing customers and first-time recipients are counted separately, so a
    // flood of made-up recipients cannot stop existing customers from signing in.
    const known = (await findAccount({ kind: 'phone', value: phone }, body.to)).kind !== 'none';
    const budget = await consumeBudget(`otp-sms-global:${known ? 'known' : 'new'}`, maxPerHour, HOUR_MS);
    if (!budget.ok) {
      await revokeOtp(phone);
      console.warn('Hourly SMS budget reached (SMS_MAX_PER_HOUR)');
      return tooManyRequests(
        600,
        'We cannot send text messages right now. Please try again later or use your email address.'
      );
    }

    try {
      const client = twilio(accountSid, authToken);
      await client.messages.create({
        body: `Your verification code is: ${issued.code}`,
        from: fromNumber,
        to: phone,
      });
    } catch (error) {
      // Nothing was delivered: do not leave a code (and its resend cool-down) behind.
      await revokeOtp(phone).catch(() => {});
      console.error('Error sending SMS:', error instanceof Error ? error.message : error);
      return NextResponse.json({ error: 'Failed to send SMS' }, { status: 500 });
    }

    return NextResponse.json({ success: true, message: 'SMS sent successfully' });
  } catch (error) {
    console.error('Verification SMS error:', error);
    return NextResponse.json({ error: 'Failed to send SMS' }, { status: 500 });
  }
}
