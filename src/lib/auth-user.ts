import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { user as userTable } from '@/lib/schema';

/**
 * The minimal, always-current view of an account that authentication needs.
 *
 * Sessions are JWTs, so without a database check a suspended or deleted user
 * would keep a working session until the token expires. Looking the user up on
 * every request would cost a query per API call, so the result is cached per
 * server instance for a short time: an account change (suspension, role
 * change) takes effect within CACHE_TTL_MS.
 */
export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  userType: string;
  status: string;
}

const CACHE_TTL_MS = 30_000;
const MAX_ENTRIES = 5_000;

type Entry = { value: AuthUser | null; expires: number };

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<AuthUser | null>>();

async function loadAuthUser(userId: string): Promise<AuthUser | null> {
  const [row] = await db
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      firstName: userTable.firstName,
      lastName: userTable.lastName,
      userType: userTable.userType,
      status: userTable.status,
    })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);

  if (!row) return null;

  const fullName = [row.firstName, row.lastName].filter(Boolean).join(' ').trim();

  return {
    id: row.id,
    email: row.email,
    name: row.name || fullName || null,
    userType: row.userType || 'customer',
    status: row.status || 'pending',
  };
}

/**
 * Look up the account behind a session. Returns null when the account no
 * longer exists. Throws only when the database itself is unavailable.
 */
export async function getAuthUser(userId: string, options: { fresh?: boolean } = {}): Promise<AuthUser | null> {
  const now = Date.now();

  if (!options.fresh) {
    const hit = cache.get(userId);
    if (hit && hit.expires > now) return hit.value;
  }

  const pending = inflight.get(userId);
  if (pending) return pending;

  const request = loadAuthUser(userId)
    .then((value) => {
      if (cache.size >= MAX_ENTRIES) {
        // Drop expired entries first; if the cache is still full, start over.
        for (const [key, entry] of cache) {
          if (entry.expires <= now) cache.delete(key);
        }
        if (cache.size >= MAX_ENTRIES) cache.clear();
      }
      cache.set(userId, { value, expires: Date.now() + CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      inflight.delete(userId);
    });

  inflight.set(userId, request);
  return request;
}

/** Forget the cached copy of a user, e.g. right after their profile changed. */
export function invalidateAuthUser(userId: string) {
  cache.delete(userId);
}
