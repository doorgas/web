import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { and, asc, gt, gte, like } from 'drizzle-orm';
import { db } from '@/lib/db';
import { user } from '@/lib/schema';
import { asId, clampInt } from '@/lib/api-utils';

/**
 * Server-to-server user export for the admin panel.
 *
 * There is no session here: the request is authenticated by an HMAC-SHA256
 * signature (hex, header `x-signature`) over
 * `${x-timestamp}:${pathname}:${search}:` with ADMIN_API_SECRET, where
 * `x-timestamp` is the sender's clock in epoch milliseconds.
 */

const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const SIGNATURE_PATTERN = /^[0-9a-f]{64}$/i;
const TIMESTAMP_PATTERN = /^\d{1,16}$/;

function verifyHmac(req: NextRequest, secret: string): boolean {
  const signature = req.headers.get('x-signature') ?? '';
  const timestamp = req.headers.get('x-timestamp') ?? '';

  if (!SIGNATURE_PATTERN.test(signature) || !TIMESTAMP_PATTERN.test(timestamp)) return false;

  const requestTime = Number(timestamp);
  if (!Number.isFinite(requestTime) || Math.abs(Date.now() - requestTime) > MAX_CLOCK_SKEW_MS) return false;

  const body = ''; // GET requests are signed with an empty body
  const base = `${timestamp}:${req.nextUrl.pathname}:${req.nextUrl.search}:${body}`;
  const expected = crypto.createHmac('sha256', secret).update(base).digest();
  const received = Buffer.from(signature, 'hex');

  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

export async function GET(req: NextRequest) {
  const secret = process.env.ADMIN_API_SECRET;
  if (!secret) {
    console.error('[admin/users] ADMIN_API_SECRET is not configured');
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });
  }

  if (!verifyHmac(req, secret)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const params = req.nextUrl.searchParams;
  const limit = clampInt(params.get('limit'), 50, 1, 200);

  const rawCursor = params.get('cursor');
  const cursor = rawCursor ? asId(rawCursor) : null; // id of the last user of the previous page
  if (rawCursor && !cursor) {
    return NextResponse.json({ error: 'Invalid cursor' }, { status: 400 });
  }

  const q = (params.get('q') ?? '').trim();
  if (q.length > 100) {
    return NextResponse.json({ error: 'Invalid search term' }, { status: 400 });
  }

  const rawUpdatedSince = params.get('updated_since');
  const updatedSince = rawUpdatedSince ? new Date(rawUpdatedSince) : null;
  if (updatedSince && Number.isNaN(updatedSince.getTime())) {
    return NextResponse.json({ error: 'Invalid updated_since' }, { status: 400 });
  }

  try {
    const conditions = [];
    if (cursor) conditions.push(gt(user.id, cursor));
    // The term is matched literally: LIKE wildcards typed by the caller are escaped.
    if (q) conditions.push(like(user.email, `%${q.replace(/[\\%_]/g, '\\$&')}%`));
    if (updatedSince) conditions.push(gte(user.updatedAt, updatedSince));

    const rows = await db
      .select({
        id: user.id,
        email: user.email,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        phone: user.phone,
        country: user.country,
        city: user.city,
        address: user.address,
        state: user.state,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        // Never include credentials, one-time codes or other secrets here.
      })
      .from(user)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(user.id))
      .limit(limit);

    const nextCursor = rows.length === limit ? rows[rows.length - 1].id : null;

    return NextResponse.json({
      data: rows,
      nextCursor,
      pagination: {
        limit,
        hasMore: !!nextCursor,
      },
    });
  } catch (error) {
    console.error('[admin/users]', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
