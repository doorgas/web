import { NextResponse } from 'next/server';

/**
 * Small in-memory fixed-window rate limiter.
 *
 * Counters live in the memory of one server instance. On a multi-instance or
 * serverless deployment every instance keeps its own counters, so this bounds
 * bursts from a single client rather than enforcing a global quota. The limits
 * that matter most for account security (OTP attempts and the resend cool-down)
 * are enforced in the database instead — see `lib/otp.ts`.
 */
type Bucket = { count: number; resetAt: number };

const MAX_BUCKETS = 20_000;
const buckets = new Map<string, Bucket>();

function prune(now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  // Still full of live buckets: drop the oldest ones (a Map iterates in insertion order).
  if (buckets.size >= MAX_BUCKETS) {
    let toDrop = buckets.size - MAX_BUCKETS + Math.ceil(MAX_BUCKETS / 10);
    for (const key of buckets.keys()) {
      if (toDrop-- <= 0) break;
      buckets.delete(key);
    }
  }
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/**
 * Count one hit against `key` and report whether it is still within `limit`
 * hits per `windowMs`.
 */
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  let bucket = buckets.get(key);

  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) prune(now);
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }

  bucket.count += 1;
  const ok = bucket.count <= limit;

  return {
    ok,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: ok ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

type HeaderBag = Headers | Record<string, unknown> | null | undefined;

function readHeader(headers: HeaderBag, name: string): string | null {
  if (!headers) return null;
  const value =
    typeof (headers as Headers).get === 'function'
      ? (headers as Headers).get(name)
      : (headers as Record<string, unknown>)[name];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/**
 * Best-effort client address for rate-limit keys. `x-real-ip` is set by the
 * hosting platform / reverse proxy; the first `x-forwarded-for` hop is only a
 * fallback because a client can prepend values to that header on some setups.
 * Accepts a Fetch `Headers` object or a plain header record (NextAuth passes
 * the latter to `authorize`). Returns 'unknown' when no proxy header is set.
 */
export function getClientIp(req: { headers: HeaderBag }): string {
  const realIp = readHeader(req.headers, 'x-real-ip');
  if (realIp) return realIp.slice(0, 64);

  const forwardedFor = readHeader(req.headers, 'x-forwarded-for');
  if (forwardedFor) return forwardedFor.split(',')[0].trim().slice(0, 64) || 'unknown';

  return 'unknown';
}

/**
 * Per-client limit for an endpoint. When the client address is unknown (no
 * reverse proxy in front of the app) all callers would share one counter, so
 * the limit is widened to act as a coarse global brake instead of letting one
 * client lock everybody else out.
 */
export function rateLimitByIp(
  req: { headers: HeaderBag },
  scope: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const ip = getClientIp(req);
  return rateLimit(`${scope}:${ip}`, ip === 'unknown' ? limit * 20 : limit, windowMs);
}

export function tooManyRequests(retryAfterSeconds: number, message = 'Too many requests. Please try again later.') {
  return NextResponse.json(
    { success: false, error: message },
    { status: 429, headers: { 'Retry-After': String(Math.max(1, retryAfterSeconds)) } }
  );
}
