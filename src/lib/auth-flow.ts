import { randomUUID } from 'crypto';
import { NextResponse } from 'next/server';
import { and, eq, inArray, isNull, notLike, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { isDuplicateKeyError } from '@/lib/db-errors';
import { globalMagicLink, magicLinkUsage, user } from '@/lib/schema';
import { sendWelcomeEmail } from '@/lib/email';
import { issueLoginTicket } from '@/lib/otp';
import { type LoginIdentifier, PHONE_PLACEHOLDER_DOMAIN, phonePlaceholderEmail } from '@/lib/identifiers';

/**
 * What happens after someone has proven that they own an email address or a
 * phone number (by entering the code that was sent to it, or by opening the
 * emailed link). Shared by /api/register, /api/auth/verify-otp and the
 * credentials provider.
 *
 * Which account does an identifier sign in to?
 *
 *  - An email address signs in to the account stored under that address.
 *  - A phone number signs in to the account that was created with it. Such an
 *    account is stored under the synthetic address `<digits>@phone.placeholder`.
 *  - For accounts that predate this rule, a phone number also signs in to the
 *    one account that has exactly this number on file, provided its email
 *    address has never been verified (`emailVerified` is empty). The profile
 *    API never lets a user who is signed in this way change the number, and
 *    marks the email as verified whenever anybody else changes theirs, so a
 *    number typed into a profile can never become a way to sign in.
 */

export type SignInMethod = 'email' | 'phone' | 'phone-legacy' | 'oauth';

type UserRow = typeof user.$inferSelect;

export type AccountLookup =
  | { kind: 'found'; account: UserRow; method: Exclude<SignInMethod, 'oauth'> }
  | { kind: 'none' }
  | { kind: 'ambiguous' };

/** The address a NEW account for this identifier is stored under. */
export function accountEmailFor(identifier: LoginIdentifier): string {
  return identifier.kind === 'email' ? identifier.value : phonePlaceholderEmail(identifier.value);
}

/**
 * Find the account an identifier signs in to. `rawInput` is the identifier
 * exactly as the person typed it; it only matters for databases with a
 * case-sensitive collation, where an older account may be stored with capitals.
 */
export async function findAccount(identifier: LoginIdentifier, rawInput?: unknown): Promise<AccountLookup> {
  if (identifier.kind === 'email') {
    const candidates = [identifier.value];
    const typed = typeof rawInput === 'string' ? rawInput.trim() : '';
    if (typed && typed !== identifier.value && typed.toLowerCase() === identifier.value) {
      candidates.push(typed);
    }

    const rows = await db.select().from(user).where(inArray(user.email, candidates)).limit(10);
    // The database compares text with its collation, which ignores case and
    // usually accents ("o" = "ö"). Only an account whose stored address is
    // exactly the verified one may be signed in, never a look-alike.
    const same = rows.filter((row) => row.email.trim().toLowerCase() === identifier.value);
    const account =
      same.find((row) => row.email === typed) ?? same.find((row) => row.email === identifier.value) ?? same[0];
    return account ? { kind: 'found', account, method: 'email' } : { kind: 'none' };
  }

  const placeholder = phonePlaceholderEmail(identifier.value);
  const rows = await db
    .select()
    .from(user)
    .where(
      or(
        eq(user.email, placeholder),
        and(
          eq(user.phone, identifier.value),
          isNull(user.emailVerified),
          notLike(user.email, `%@${PHONE_PLACEHOLDER_DOMAIN}`)
        )
      )
    )
    .limit(3);

  const created = rows.find((row) => row.email.toLowerCase() === placeholder);
  if (created) return { kind: 'found', account: created, method: 'phone' };

  // Exact comparison again: the collation must not decide who signs in.
  const legacy = rows.filter((row) => row.phone === identifier.value);
  if (legacy.length === 1) return { kind: 'found', account: legacy[0], method: 'phone-legacy' };
  return legacy.length === 0 ? { kind: 'none' } : { kind: 'ambiguous' };
}

const optionalText = (value: unknown, maxLength: number): string | null => {
  if (typeof value !== 'string') return null;
  const text = value.trim().slice(0, maxLength);
  return text || null;
};

async function respondForExistingUser(account: UserRow): Promise<NextResponse> {
  if (account.status === 'approved') {
    // Proof that the code was verified; the credentials provider only signs a
    // user in when it is given this ticket.
    const loginToken = await issueLoginTicket(account.id);
    return NextResponse.json({
      success: true,
      message: 'User logged in successfully.',
      loginToken,
      redirectUrl: '/dashboard',
    });
  }

  if (account.status === 'suspended') {
    return NextResponse.json(
      {
        success: false,
        message: 'Your account has been suspended. Please contact support.',
        suspended: true,
      },
      { status: 403 }
    );
  }

  return NextResponse.json(
    {
      success: false,
      message: 'Your account is pending approval. Please wait for admin approval before logging in.',
      requiresApproval: true,
    },
    { status: 403 }
  );
}

function respondAmbiguous(): NextResponse {
  const message =
    'This phone number is linked to more than one account. Please sign in with your email address or contact support.';
  return NextResponse.json({ success: false, error: message, message }, { status: 409 });
}

export interface SignUpDetails {
  /** The identifier exactly as typed (see findAccount). */
  rawIdentifier?: unknown;
  name?: unknown;
  note?: unknown;
  /** Invitation token from a `?magic=` link; auto-approves a NEW account when valid. */
  magicToken?: unknown;
}

/**
 * Finish a verified sign-in: log an approved user in, explain why a pending or
 * suspended user cannot log in yet, or create the account on first use.
 *
 * Only call this after `verifyOtpCode` / `verifyLinkToken` returned 'ok' for
 * the same identifier.
 */
export async function completeVerifiedSignIn(
  identifier: LoginIdentifier,
  details: SignUpDetails = {}
): Promise<NextResponse> {
  const existing = await findAccount(identifier, details.rawIdentifier);
  if (existing.kind === 'found') return respondForExistingUser(existing.account);
  if (existing.kind === 'ambiguous') return respondAmbiguous();

  // --- First sign-in: create the account -------------------------------------
  const magicToken = optionalText(details.magicToken, 255);
  let invitation: { id: string } | null = null;
  if (magicToken) {
    const [link] = await db
      .select({ id: globalMagicLink.id, isEnabled: globalMagicLink.isEnabled })
      .from(globalMagicLink)
      .where(eq(globalMagicLink.token, magicToken))
      .limit(1);
    if (link && link.isEnabled) invitation = { id: link.id };
  }

  const name = optionalText(details.name, 255);
  const userId = randomUUID();

  try {
    await db.insert(user).values({
      id: userId,
      name,
      note: optionalText(details.note, 2000),
      email: accountEmailFor(identifier),
      phone: identifier.kind === 'phone' ? identifier.value : null,
      emailVerified: identifier.kind === 'email' ? new Date() : null,
      status: invitation ? 'approved' : 'pending',
    });
  } catch (error) {
    // Two verifications for the same new identifier raced; the account exists now.
    if (isDuplicateKeyError(error)) {
      const again = await findAccount(identifier, details.rawIdentifier);
      if (again.kind === 'found') return respondForExistingUser(again.account);
      // The database considers this address equal to an existing account's
      // (for example it differs only by an accent). Never sign in to that one.
      return NextResponse.json(
        {
          success: false,
          error: 'An account with a very similar address already exists. Please use that address or contact support.',
        },
        { status: 409 }
      );
    }
    throw error;
  }

  if (identifier.kind === 'email') {
    // The account exists either way; a failed welcome mail must not fail the sign-up.
    try {
      await sendWelcomeEmail(identifier.value, name || undefined);
    } catch (error) {
      console.error('Failed to send welcome email:', error);
    }
  }

  if (invitation) {
    try {
      await db.insert(magicLinkUsage).values({
        id: randomUUID(),
        userId,
        magicLinkId: invitation.id,
        ipAddress: null,
        userAgent: null,
      });
    } catch (error) {
      console.error('Failed to record magic link usage:', error);
    }

    const loginToken = await issueLoginTicket(userId);
    return NextResponse.json({
      success: true,
      message: 'Account created and automatically approved via magic link! You can now login.',
      requiresApproval: false,
      autoApproved: true,
      loginToken,
      redirectUrl: '/dashboard',
    });
  }

  return NextResponse.json({
    success: true,
    message:
      'Account created successfully! Your account is pending approval. You will be able to login once an admin approves your account.',
    requiresApproval: true,
  });
}
