import type { AuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import FacebookProvider from "next-auth/providers/facebook";
import CredentialsProvider from "next-auth/providers/credentials";
import { DrizzleAdapter } from "@auth/drizzle-adapter";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { user as userTable, account as accountTable } from "@/lib/schema";
import { findAccount, type SignInMethod } from "@/lib/auth-flow";
import { getAuthUser, type AuthUser } from "@/lib/auth-user";
import { normalizeEmail, normalizeIdentifier } from "@/lib/identifiers";
import { consumeLoginTicket } from "@/lib/otp";
import { rateLimitByIp } from "@/lib/rate-limit";
import { SESSION_VERSION } from "@/lib/session-version";

// Extend the built-in session types
declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      email?: string | null;
      name?: string | null;
      image?: string | null;
      userType?: string | null;
      /** How this session was established (see SignInMethod). */
      signInMethod?: SignInMethod | null;
    }
  }

  interface User {
    id: string;
    userType?: string | null;
    signInMethod?: SignInMethod;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id: string;
    /** Session format version; tokens of another version are rejected. */
    sv?: number;
    /** How the user proved who they are. */
    amr?: SignInMethod;
    userType?: string;
  }
}

const providers: AuthOptions["providers"] = [];

// Social sign-in is only offered when it is configured; a provider with empty
// credentials would otherwise fail at request time.
if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  providers.push(
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    })
  );
}

if (process.env.FACEBOOK_CLIENT_ID && process.env.FACEBOOK_CLIENT_SECRET) {
  providers.push(
    FacebookProvider({
      clientId: process.env.FACEBOOK_CLIENT_ID,
      clientSecret: process.env.FACEBOOK_CLIENT_SECRET,
    })
  );
}

providers.push(
  CredentialsProvider({
    name: "credentials",
    credentials: {
      email: { label: "Email or Phone", type: "text" },
      loginToken: { label: "Login token", type: "text" },
    },
    /**
     * Knowing an email address or phone number is not enough to sign in: the
     * caller must also present the single-use login ticket that /api/register
     * or /api/auth/verify-otp hands out after the emailed / texted code has
     * been verified for that very account.
     */
    async authorize(credentials, req) {
      if (!rateLimitByIp({ headers: req?.headers }, "sign-in", 30, 10 * 60 * 1000).ok) return null;

      const identifier = normalizeIdentifier(credentials?.email);
      const ticket = credentials?.loginToken;
      if (!identifier || typeof ticket !== "string" || !ticket) return null;

      const lookup = await findAccount(identifier, credentials?.email);
      if (lookup.kind !== "found") return null;

      // Only approved users may sign in (pending and suspended accounts are refused).
      const account = lookup.account;
      if (account.status !== "approved") return null;

      if (!(await consumeLoginTicket(account.id, ticket))) return null;

      return {
        id: account.id,
        email: account.email,
        name: account.name,
        signInMethod: lookup.method,
      };
    },
  })
);

export const authOptions: AuthOptions = {
  adapter: DrizzleAdapter(db),
  secret: process.env.NEXTAUTH_SECRET,
  providers,
  pages: {
    signIn: "/register",
  },
  session: {
    strategy: "jwt",
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      // The credentials provider has already done all its checks in authorize().
      if (!account || account.provider === "credentials") return true;

      // --- Social sign-in (Google, Facebook) ----------------------------------
      // 1. An identity that is already linked signs in to the account it is
      //    linked to, provided that account is approved.
      const [link] = await db
        .select({ userId: accountTable.userId })
        .from(accountTable)
        .where(
          and(
            eq(accountTable.provider, account.provider),
            eq(accountTable.providerAccountId, account.providerAccountId)
          )
        )
        .limit(1);

      if (link) {
        const linked = await getAuthUser(link.userId, { fresh: true });
        return !!linked && linked.status === "approved";
      }

      // 2. First social sign-in: link it to the existing, approved account with
      //    the same email address, but only when the provider vouches that the
      //    person owns that address. Otherwise anyone could take over an
      //    account by creating a social profile with the victim's address.
      const providerVerifiedEmail =
        account.provider === "google" &&
        (profile as { email_verified?: unknown } | undefined)?.email_verified === true;
      const email = normalizeEmail(user?.email);
      if (!providerVerifiedEmail || !email) return false;

      const existing = await findAccount({ kind: "email", value: email }, user?.email);
      if (existing.kind !== "found" || existing.account.status !== "approved") {
        // Unknown people register (and get approved) through the sign-up form first.
        return false;
      }

      await db.insert(accountTable).values({
        userId: existing.account.id,
        provider: account.provider,
        providerAccountId: account.providerAccountId,
        type: account.type,
        access_token: account.access_token,
        expires_at: account.expires_at ? new Date(account.expires_at * 1000) : null,
        token_type: account.token_type,
        scope: account.scope,
        id_token: account.id_token,
      });

      // The provider has verified the address, so record that.
      await db
        .update(userTable)
        .set({ emailVerified: new Date() })
        .where(and(eq(userTable.id, existing.account.id), isNull(userTable.emailVerified)));

      return true;
    },

    async jwt({ token, user, account }) {
      if (user) {
        // A sign-in that just succeeded.
        token.id = user.id;
        token.sv = SESSION_VERSION;
        token.amr = account?.provider === "credentials" ? user.signInMethod ?? "email" : "oauth";
      } else if (token.sv !== SESSION_VERSION || typeof token.id !== "string" || !token.id) {
        // Issued before sign-in required a verified code: not trustworthy.
        // Throwing makes NextAuth drop the session cookie.
        throw new Error("Session is no longer valid. Please sign in again.");
      }

      let current: AuthUser | null;
      try {
        current = await getAuthUser(token.id, { fresh: Boolean(user) });
      } catch (error) {
        // The database is unreachable: keep the session as it is rather than
        // signing everybody out. Handlers that need the database fail anyway.
        console.error("Could not refresh the session user:", error);
        return token;
      }

      // Deleted, suspended or no-longer-approved accounts lose their session
      // (within the cache lifetime of getAuthUser).
      if (!current || current.status !== "approved") {
        throw new Error("Account is not active.");
      }

      token.userType = current.userType;
      token.email = current.email;
      token.name = current.name ?? token.name ?? null;
      return token;
    },

    async session({ session, token }) {
      if (session.user && token.id) {
        session.user.id = token.id;
        session.user.userType = token.userType ?? "customer";
        session.user.signInMethod = token.amr ?? null;
        session.user.email = token.email ?? session.user.email ?? null;
        session.user.name = token.name ?? session.user.name ?? null;
      }
      return session;
    },
  },
};
