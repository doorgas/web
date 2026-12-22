/**
 * Normalisation of the identifiers people sign in with (an email address or a
 * phone number). Shared by the browser and the server so both sides always agree
 * on the exact string an OTP is issued for and looked up by.
 */

export type LoginIdentifier = { kind: 'email' | 'phone'; value: string };

const EMAIL_PATTERN = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;
const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
const PHONE_INPUT_PATTERN = /^\+?[\d\s\-().]+$/;

/** Domain used for the synthetic email of accounts that registered with a phone number. */
export const PHONE_PLACEHOLDER_DOMAIN = 'phone.placeholder';

export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  // No control or invisible formatting characters.
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/.test(email)) return null;
  // Placeholder addresses belong to phone accounts and can never be claimed as an email.
  if (email.endsWith(`@${PHONE_PLACEHOLDER_DOMAIN}`)) return null;
  return EMAIL_PATTERN.test(email) ? email : null;
}

/**
 * Normalise a phone number to E.164 (`+15551234567`). Numbers typed without a
 * country code are treated as US/Canada numbers, matching the sign-in form.
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const input = raw.trim();
  if (!input || !PHONE_INPUT_PATTERN.test(input)) return null;

  const hasPlus = input.startsWith('+');
  const digits = input.replace(/\D/g, '');
  if (!digits) return null;

  let e164: string;
  if (hasPlus) e164 = `+${digits}`;
  else if (digits.length === 10) e164 = `+1${digits}`;
  else e164 = `+${digits}`;

  return E164_PATTERN.test(e164) ? e164 : null;
}

/** Decide whether the input is an email address or a phone number and normalise it. */
export function normalizeIdentifier(raw: unknown): LoginIdentifier | null {
  if (typeof raw !== 'string') return null;

  if (raw.includes('@')) {
    const email = normalizeEmail(raw);
    return email ? { kind: 'email', value: email } : null;
  }

  const phone = normalizePhone(raw);
  return phone ? { kind: 'phone', value: phone } : null;
}

/** The unique synthetic email stored on an account that registered with a phone number. */
export function phonePlaceholderEmail(e164Phone: string): string {
  return `${e164Phone.replace(/\D/g, '')}@${PHONE_PLACEHOLDER_DOMAIN}`;
}

export function isPhonePlaceholderEmail(email: string | null | undefined): boolean {
  return !!email && email.toLowerCase().endsWith(`@${PHONE_PLACEHOLDER_DOMAIN}`);
}
