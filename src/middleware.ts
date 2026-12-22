import { NextResponse, type NextRequest } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { SESSION_VERSION } from '@/lib/session-version';

/**
 * Route gate: everything except the sign-in flow, the licence set-up flow and
 * a handful of deliberately public endpoints requires a signed-in session.
 *
 * This file must live in `src/` (next to `src/app`), otherwise Next.js does
 * not load it at all.
 *
 * The gate is the first line of defence only. Every API route handler also
 * authenticates and authorises the caller itself (see `src/lib/api-auth.ts`);
 * never rely on this file alone.
 */

/** Pages that work without a session. */
const PUBLIC_PAGES = new Set(['/register', '/verify-otp', '/license-setup', '/license-invalid']);

/** API endpoints that work without a session (exact paths). */
const PUBLIC_API_PATHS = new Set([
  '/api/register', // verifies a one-time code
  '/api/email/send', // sends a one-time code (rate limited)
  '/api/twilio/send-sms', // sends a one-time code (rate limited)
  '/api/settings/store', // store name, logo and colours only
  '/api/debug/test-license-connection', // used by /license-setup
  '/api/debug/verify-license', // used by /license-setup
]);

/** API prefixes that work without a session. */
const PUBLIC_API_PREFIXES = [
  '/api/auth/', // NextAuth and code / link verification
  '/api/license/', // licence status and activation for this storefront
  '/api/admin/', // called by the admin panel; authenticated by an HMAC signature
];

/** Diagnostic pages and endpoints: only reachable while ENABLE_DEBUG_TOOLS=true. */
const DEBUG_PAGE_PREFIXES = ['/debug/', '/test-admin-connection'];
const DEBUG_API_PREFIX = '/api/debug/';

function isPublicApi(pathname: string): boolean {
  return PUBLIC_API_PATHS.has(pathname) || PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isDebugPage(pathname: string): boolean {
  return DEBUG_PAGE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

async function hasValidSession(req: NextRequest): Promise<boolean> {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return false;

  // The cookie is called `__Secure-next-auth.session-token` on HTTPS and
  // `next-auth.session-token` otherwise; accept whichever NextAuth has set.
  for (const secureCookie of [true, false]) {
    try {
      const token = await getToken({ req, secret, secureCookie });
      if (token) {
        return typeof token.id === 'string' && token.id !== '' && token.sv === SESSION_VERSION;
      }
    } catch {
      // A malformed cookie is simply not a session.
    }
  }
  return false;
}

export async function middleware(req: NextRequest) {
  // Normalise so `/API/...` or a trailing slash cannot dodge the rules below.
  const pathname = req.nextUrl.pathname.replace(/\/+$/, '') || '/';
  const lowerPath = pathname.toLowerCase();
  const isApi = lowerPath === '/api' || lowerPath.startsWith('/api/');
  const debugTools = process.env.ENABLE_DEBUG_TOOLS === 'true';

  if (isApi) {
    if (isPublicApi(pathname)) return NextResponse.next();

    if (lowerPath.startsWith(DEBUG_API_PREFIX)) {
      // /api/debug/check-domain is used by signed-in pages and handled below.
      if (lowerPath !== '/api/debug/check-domain') {
        return debugTools
          ? NextResponse.next()
          : NextResponse.json({ success: false, error: 'Not found' }, { status: 404 });
      }
    }

    if (await hasValidSession(req)) return NextResponse.next();
    return NextResponse.json({ success: false, error: 'Authentication required' }, { status: 401 });
  }

  if (PUBLIC_PAGES.has(pathname)) return NextResponse.next();

  if (isDebugPage(lowerPath)) {
    return debugTools ? NextResponse.next() : new NextResponse('Not found', { status: 404 });
  }

  if (await hasValidSession(req)) return NextResponse.next();

  return NextResponse.redirect(new URL('/register', req.url));
}

export const config = {
  matcher: [
    // Every API request, whatever its path looks like.
    '/api/:path*',
    // Every page; only Next.js internals and files served from /public
    // (top-level names with a static file extension) are skipped.
    '/((?!api/|_next/|favicon\\.ico$|robots\\.txt$|[^/]+\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest)$).*)',
  ],
};
