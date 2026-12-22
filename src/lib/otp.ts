import { createHash, randomBytes, randomInt } from 'crypto';
import bcrypt from 'bcrypt';
import { and, eq, gt, inArray, lt, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { isContentionError } from '@/lib/db-errors';
import { verification_tokens } from '@/lib/schema';

/**
 * One-time codes for sign-in / registration, and the single-use "login ticket"
 * that proves to NextAuth that a code was verified.
 *
 * Everything is stored in the existing `verification_tokens` table so no schema
 * change is needed:
 *
 *   identifier                     token                    otp               expires
 *   -----------------------------  -----------------------  ----------------  -------
 *   <email | +phone> (see otpKey)  bcrypt(link token)       bcrypt(6 digits)  code expiry
 *   otp-attempts:<sha256(id)>      number of attempts used  'otp-attempts'    code expiry
 *   login-ticket:<userId>          sha256(ticket)           'login-ticket'    +2 minutes
 *   budget:<sha256(key)>           number of uses           'rate-budget'     end of window
 *
 * Real identifiers always contain '@' or start with '+', so they can never
 * collide with the prefixed bookkeeping rows.
 *
 * These limits live in the database on purpose: unlike in-memory counters they
 * hold across server instances and restarts.
 */

export const OTP_TTL_MS = 15 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** Codes that may be requested for one email address / phone number per hour. */
export const OTP_MAX_SENDS_PER_HOUR = 6;
const HOUR_MS = 60 * 60 * 1000;
const LOGIN_TICKET_TTL_MS = 2 * 60 * 1000;
const BCRYPT_ROUNDS = 10;

const ATTEMPTS_PREFIX = 'otp-attempts:';
const ATTEMPTS_MARKER = 'otp-attempts';
const TICKET_PREFIX = 'login-ticket:';
const TICKET_MARKER = 'login-ticket';
const BUDGET_PREFIX = 'budget:';
const BUDGET_MARKER = 'rate-budget';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const attemptsKey = (identifier: string) => `${ATTEMPTS_PREFIX}${sha256(identifier)}`;

/**
 * Row key of the pending code for an identifier. The database compares text
 * with a collation that ignores case and usually accents ("o" = "ö"), so an
 * identifier with characters outside printable ASCII is stored under its hash.
 * A look-alike address can then never read, replace or block another
 * address's code.
 */
const otpKey = (identifier: string) =>
  /^[\x21-\x7e]+$/.test(identifier) ? identifier : `otp-id:${sha256(identifier)}`;

export interface BudgetResult {
  ok: boolean;
  retryAfterSeconds: number;
}

/**
 * Database-backed fixed-window counter: allow at most `max` uses of `key` per
 * `windowMs`, across every server instance. Returns ok=false once the window
 * is used up.
 */
export async function consumeBudget(key: string, max: number, windowMs: number): Promise<BudgetResult> {
  const identifier = `${BUDGET_PREFIX}${sha256(key)}`;
  const now = new Date();
  const thisWindow = and(
    eq(verification_tokens.identifier, identifier),
    eq(verification_tokens.otp, BUDGET_MARKER)
  );

  // Fast path: a window is open and has room left (atomic, so parallel requests cannot overshoot).
  const [bumped] = await db
    .update(verification_tokens)
    .set({ token: sql`CAST(CAST(${verification_tokens.token} AS UNSIGNED) + 1 AS CHAR)` })
    .where(
      and(
        thisWindow,
        gt(verification_tokens.expires, now),
        sql`CAST(${verification_tokens.token} AS UNSIGNED) < ${max}`
      )
    );
  if (bumped.affectedRows >= 1) return { ok: true, retryAfterSeconds: 0 };

  const [open] = await db
    .select({ expires: verification_tokens.expires })
    .from(verification_tokens)
    .where(and(thisWindow, gt(verification_tokens.expires, now)))
    .limit(1);
  if (open) {
    const waitMs = new Date(open.expires).getTime() - now.getTime();
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  // No window yet, or the previous one is over: start a new one.
  try {
    await db.transaction(async (tx) => {
      await tx.delete(verification_tokens).where(thisWindow);
      await tx.insert(verification_tokens).values({
        identifier,
        token: '1',
        otp: BUDGET_MARKER,
        expires: new Date(now.getTime() + windowMs),
      });
    });
  } catch (error) {
    if (!isContentionError(error)) throw error;
    // A parallel request opened the window at the same moment: count against that one.
    const [retried] = await db
      .update(verification_tokens)
      .set({ token: sql`CAST(CAST(${verification_tokens.token} AS UNSIGNED) + 1 AS CHAR)` })
      .where(
        and(
          thisWindow,
          gt(verification_tokens.expires, now),
          sql`CAST(${verification_tokens.token} AS UNSIGNED) < ${max}`
        )
      );
    if (retried.affectedRows < 1) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)) };
    }
  }
  return { ok: true, retryAfterSeconds: 0 };
}

export type IssueOtpResult =
  | { ok: true; code: string; linkToken: string; expiresAt: Date }
  /** `cooldown`: a code was sent moments ago and is still valid. */
  | { ok: false; retryAfterSeconds: number; reason: 'cooldown' | 'limit' };

export type VerifyOtpResult = 'ok' | 'invalid' | 'expired' | 'locked' | 'not_found';

/**
 * Create a fresh 6-digit code (and an emailed-link token) for a normalised
 * identifier, replacing any previous one. Refuses to issue a new code while the
 * previous one is younger than the resend cool-down.
 */
export async function issueOtp(identifier: string): Promise<IssueOtpResult> {
  const now = Date.now();
  const key = otpKey(identifier);

  const [existing] = await db
    .select({ expires: verification_tokens.expires })
    .from(verification_tokens)
    .where(eq(verification_tokens.identifier, key))
    .limit(1);

  if (existing) {
    const issuedAt = new Date(existing.expires).getTime() - OTP_TTL_MS;
    const waitMs = issuedAt + OTP_RESEND_COOLDOWN_MS - now;
    if (waitMs > 0) {
      return { ok: false, retryAfterSeconds: Math.ceil(waitMs / 1000), reason: 'cooldown' };
    }
  }

  // Bounds both nuisance messages to one recipient and guessing across re-issued codes.
  const budget = await consumeBudget(`otp-send:${identifier}`, OTP_MAX_SENDS_PER_HOUR, HOUR_MS);
  if (!budget.ok) {
    return { ok: false, retryAfterSeconds: budget.retryAfterSeconds, reason: 'limit' };
  }

  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  const linkToken = randomBytes(32).toString('base64url');
  const [otpHash, tokenHash] = await Promise.all([
    bcrypt.hash(code, BCRYPT_ROUNDS),
    bcrypt.hash(linkToken, BCRYPT_ROUNDS),
  ]);
  const expiresAt = new Date(now + OTP_TTL_MS);
  const counterKey = attemptsKey(identifier);

  try {
    await db.transaction(async (tx) => {
      await tx
        .delete(verification_tokens)
        .where(inArray(verification_tokens.identifier, [key, counterKey]));
      await tx.insert(verification_tokens).values([
        { identifier: key, token: tokenHash, otp: otpHash, expires: expiresAt },
        { identifier: counterKey, token: '0', otp: ATTEMPTS_MARKER, expires: expiresAt },
      ]);
    });
  } catch (error) {
    // Two requests for the same recipient at the same instant: the other one issued the code.
    if (isContentionError(error)) {
      return { ok: false, retryAfterSeconds: Math.ceil(OTP_RESEND_COOLDOWN_MS / 1000), reason: 'cooldown' };
    }
    throw error;
  }

  // Opportunistic housekeeping: rows that expired more than a day ago are useless.
  db.delete(verification_tokens)
    .where(lt(verification_tokens.expires, new Date(now - 24 * 60 * 60 * 1000)))
    .catch(() => {});

  return { ok: true, code, linkToken, expiresAt };
}

/**
 * Atomically use up one verification attempt. Returns false once the attempt
 * budget for the current code is exhausted (or no budget exists), which makes
 * brute-forcing the 6-digit code infeasible even with parallel requests.
 */
async function claimAttempt(identifier: string): Promise<boolean> {
  const [result] = await db
    .update(verification_tokens)
    .set({ token: sql`CAST(CAST(${verification_tokens.token} AS UNSIGNED) + 1 AS CHAR)` })
    .where(
      and(
        eq(verification_tokens.identifier, attemptsKey(identifier)),
        eq(verification_tokens.otp, ATTEMPTS_MARKER),
        sql`CAST(${verification_tokens.token} AS UNSIGNED) < ${OTP_MAX_ATTEMPTS}`
      )
    );
  return result.affectedRows === 1;
}

/** Remove the pending code for an identifier, e.g. when it could not be delivered. */
export async function revokeOtp(identifier: string) {
  await db
    .delete(verification_tokens)
    .where(inArray(verification_tokens.identifier, [otpKey(identifier), attemptsKey(identifier)]));
}

async function verifySecret(
  identifier: string,
  secret: string,
  column: 'otp' | 'token'
): Promise<VerifyOtpResult> {
  const key = otpKey(identifier);
  const [row] = await db
    .select()
    .from(verification_tokens)
    .where(eq(verification_tokens.identifier, key))
    .limit(1);

  // Exact comparison on top of the collation-based lookup: a code issued for
  // any other identifier must never verify this one.
  if (!row || row.identifier !== key) return 'not_found';

  if (Date.now() > new Date(row.expires).getTime()) {
    await revokeOtp(identifier);
    return 'expired';
  }

  // Count the attempt BEFORE comparing so concurrent guesses cannot exceed the budget.
  // Only the 6-digit code is guessable; the 256-bit link token is not, and it must
  // keep working when somebody else has used up the code attempts.
  if (column === 'otp' && !(await claimAttempt(identifier))) return 'locked';

  const matches = await bcrypt.compare(secret, column === 'otp' ? row.otp : row.token);
  if (!matches) return 'invalid';

  // Single use.
  await revokeOtp(identifier);
  return 'ok';
}

/** Check the 6-digit code that was sent to `identifier`. */
export function verifyOtpCode(identifier: string, code: string): Promise<VerifyOtpResult> {
  return verifySecret(identifier, code, 'otp');
}

/** Check the token from the emailed verification link for `identifier`. */
export function verifyLinkToken(identifier: string, token: string): Promise<VerifyOtpResult> {
  return verifySecret(identifier, token, 'token');
}

/** User-facing message for a failed verification. */
export function otpFailureMessage(result: Exclude<VerifyOtpResult, 'ok'>): string {
  switch (result) {
    case 'expired':
      return 'This verification code has expired. Please request a new one.';
    case 'locked':
      return 'Too many incorrect attempts. Please request a new verification code.';
    case 'not_found':
    case 'invalid':
    default:
      return 'Invalid verification code. Please try again.';
  }
}

/**
 * Issue a short-lived, single-use ticket for a user whose identity was just
 * verified. The credentials provider only signs a user in when it is presented
 * with a valid ticket, so knowing an email address alone is never enough.
 */
export async function issueLoginTicket(userId: string): Promise<string> {
  const ticket = randomBytes(32).toString('base64url');
  const identifier = `${TICKET_PREFIX}${userId}`;
  const now = Date.now();

  await db
    .delete(verification_tokens)
    .where(and(eq(verification_tokens.identifier, identifier), lt(verification_tokens.expires, new Date(now))));

  await db.insert(verification_tokens).values({
    identifier,
    token: sha256(ticket),
    otp: TICKET_MARKER,
    expires: new Date(now + LOGIN_TICKET_TTL_MS),
  });

  return ticket;
}

/** Redeem a login ticket. Succeeds at most once per ticket. */
export async function consumeLoginTicket(userId: string, ticket: string): Promise<boolean> {
  if (!ticket || ticket.length > 128) return false;

  const [result] = await db
    .delete(verification_tokens)
    .where(
      and(
        eq(verification_tokens.identifier, `${TICKET_PREFIX}${userId}`),
        eq(verification_tokens.token, sha256(ticket)),
        eq(verification_tokens.otp, TICKET_MARKER),
        gt(verification_tokens.expires, new Date())
      )
    );

  return result.affectedRows === 1;
}
