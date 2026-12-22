import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { eq } from 'drizzle-orm';
import { authOptions } from '@/lib/auth';
import { db } from '@/lib/db';
import { drivers } from '@/lib/schema';
import type { SignInMethod } from '@/lib/auth-flow';

/**
 * Server-side authentication / authorisation helpers for API routes and
 * server actions.
 *
 * The identity of the caller must always come from the session. Never trust a
 * `userId` / `driverId` supplied in the query string or request body.
 *
 * Usage:
 *
 *   const auth = await requireUser();
 *   if (!auth.ok) return auth.response;
 *   // auth.user.id is the signed-in user
 */

export interface SessionUser {
  id: string;
  email: string | null;
  name: string | null;
  userType: string;
  /** How this session was established ('email', 'phone', 'phone-legacy' or 'oauth'). */
  signInMethod: SignInMethod | null;
}

export type DriverRecord = typeof drivers.$inferSelect;

type AuthFailure = { ok: false; response: NextResponse };
export type UserAuthResult = { ok: true; user: SessionUser } | AuthFailure;
export type DriverAuthResult = { ok: true; user: SessionUser; driver: DriverRecord } | AuthFailure;

export function unauthorized(message = 'Authentication required') {
  return NextResponse.json({ success: false, error: message }, { status: 401 });
}

export function forbidden(message = 'You do not have permission to perform this action') {
  return NextResponse.json({ success: false, error: message }, { status: 403 });
}

/** The signed-in user, or null when there is no valid session. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const session = await getServerSession(authOptions);
  const id = session?.user?.id;
  if (!id) return null;

  return {
    id,
    email: session.user.email ?? null,
    name: session.user.name ?? null,
    userType: session.user.userType || 'customer',
    signInMethod: session.user.signInMethod ?? null,
  };
}

/**
 * Require a signed-in user. A session only exists for approved accounts: the
 * NextAuth callbacks in lib/auth.ts drop it as soon as the account is
 * suspended, deleted or no longer approved.
 */
export async function requireUser(): Promise<UserAuthResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, response: unauthorized() };
  return { ok: true, user };
}

/** The driver profile that belongs to a user, if they are an active driver. */
export async function getDriverForUser(userId: string): Promise<DriverRecord | null> {
  const [driver] = await db.select().from(drivers).where(eq(drivers.userId, userId)).limit(1);
  if (!driver || driver.isActive === false) return null;
  return driver;
}

/**
 * Require a signed-in user who is an active driver. The driver record is
 * resolved from the session, so a caller can only ever act as themselves.
 */
export async function requireDriver(): Promise<DriverAuthResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, response: unauthorized() };

  if (user.userType !== 'driver') {
    return { ok: false, response: forbidden('Driver access required') };
  }

  const driver = await getDriverForUser(user.id);
  if (!driver) {
    return { ok: false, response: forbidden('Driver access required') };
  }

  return { ok: true, user, driver };
}
