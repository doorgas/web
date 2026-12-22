/**
 * Version of the session token format.
 *
 * A session token that carries a different version (or none) is rejected, both
 * by the route gate in `src/middleware.ts` and by the NextAuth callbacks in
 * `src/lib/auth.ts`. Version 1 tokens were issued without proof that the person
 * had verified a code, so they must not be honoured. Raise the number whenever
 * every session issued so far has to be invalidated; everybody then signs in
 * once more.
 *
 * This file must stay free of imports: the middleware runs on the Edge runtime.
 */
export const SESSION_VERSION = 2;
