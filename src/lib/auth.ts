import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { ACCESS_TOKEN_TTL_MS, REFRESH_TOKEN_TTL_MS } from "@/lib/auth-constants";

export const LOGIN_LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_LOCKOUT_THRESHOLD = 5;

/**
 * Verifies a username+password pair against the User table (active accounts only),
 * independent of the full NextAuth sign-in flow (no lockout bookkeeping here — that
 * stays in `authorize()` below). Used both by `authorize()` and by re-auth-gated
 * server actions elsewhere (e.g. confirming a retroactive cost edit).
 */
export async function verifyCredentials(username: string, password: string) {
  const user = await prisma.user.findUnique({ where: { username: username.trim() } });
  if (!user || !user.isActive) return null;
  const isValid = await bcrypt.compare(password, user.passwordHash);
  if (!isValid) return null;
  return { id: user.id, name: user.name, email: user.email, role: user.role, username: user.username };
}

const ACCOUNT_CACHE_MS = 10_000;
type Account = { isActive: boolean; role: "admin" | "manager" | "staff" } | null;
const accounts = new Map<string, { at: number; account: Promise<Account> }>();

/**
 * The account's current status and role. One page load asks several times, so the answer is kept
 * for a few seconds: disabling someone or changing their role takes effect within ACCOUNT_CACHE_MS.
 */
function currentAccount(id: string): Promise<Account> {
  const now = Date.now();
  const known = accounts.get(id);
  if (known && now - known.at < ACCOUNT_CACHE_MS) return known.account;
  const account = prisma.user.findUnique({ where: { id }, select: { isActive: true, role: true } });
  const entry = { at: now, account: Promise.resolve(account) };
  if (accounts.size > 500) accounts.clear();
  accounts.set(id, entry);
  entry.account.catch(() => accounts.delete(id)); // a failed lookup must be retried, not remembered
  return entry.account;
}

export const authOptions: NextAuthOptions = {
  session: {
    strategy: "jwt",
    // Outer cookie ceiling — matches the refresh window. middleware.ts is what
    // actually renews the cookie on activity (Server Components can't write
    // cookies in the App Router), so this is the hard cap for a fully idle browser.
    maxAge: REFRESH_TOKEN_TTL_MS / 1000,
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        if (!credentials?.username || !credentials?.password) {
          return null;
        }

        const username = credentials.username.trim();

        // Same lockout applies whether the username exists or not, and every
        // failure (bad username, inactive account, wrong password) is logged
        // identically below — a distinguishable response here would let an
        // attacker use the lockout itself to enumerate valid usernames.
        const recentFailures = await prisma.auditLog.count({
          where: { action: "LoginFailure", entityId: username, createdAt: { gte: new Date(Date.now() - LOGIN_LOCKOUT_WINDOW_MS) } },
        });
        if (recentFailures >= LOGIN_LOCKOUT_THRESHOLD) {
          throw new Error("TooManyAttempts");
        }

        const verified = await verifyCredentials(username, credentials.password);
        if (!verified) {
          // Look the user up again just for the audit log's userId (may be undefined
          // if the username itself doesn't exist) — verifyCredentials() intentionally
          // doesn't expose *why* it failed, so this is a separate, lightweight lookup.
          const user = await prisma.user.findUnique({ where: { username } });
          await prisma.auditLog.create({
            data: { action: "LoginFailure", entityType: "User", entityId: username, userId: user?.id, details: {} },
          }).catch(() => {});
          return null;
        }

        return {
          id: verified.id,
          name: verified.name ?? verified.username,
          email: verified.email,
          role: verified.role,
          username: verified.username,
        };
      },
    }),
  ],
  callbacks: {
    // Owns only the initial sign-in shape. The 30-minute-access / 40-minute-refresh
    // expiry transitions are decided and persisted in middleware.ts, since that's
    // the one place able to both read and rewrite the session cookie on every
    // request — a Server Component's getServerSession() call is read-only here.
    jwt({ token, user }) {
      if (user) {
        const authUser = user as { role?: "admin" | "manager" | "staff"; username?: string };
        const now = Date.now();
        token.role = authUser.role;
        token.username = authUser.username;
        token.accessTokenExpires = now + ACCESS_TOKEN_TTL_MS;
        token.refreshTokenExpires = now + REFRESH_TOKEN_TTL_MS;
        delete token.error;
      }
      return token;
    },
    // An expired login or a disabled account gets a session with no user, so every
    // `session?.user` check refuses it. The role comes from the database, not the token, so a role
    // change also applies to people who are already logged in.
    async session({ session, token }) {
      const account = token.error || !token.sub ? null : await currentAccount(token.sub);
      if (!account?.isActive) {
        return { expires: session.expires, error: token.error ?? "AccountDisabled" } as typeof session;
      }
      if (session.user) {
        session.user.id = token.sub ?? "";
        session.user.role = account.role;
        session.user.username = (token.username as string | undefined) ?? "";
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
