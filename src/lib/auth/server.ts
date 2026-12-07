import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { googleSocialProviderConfig } from "./googleProvider";

/**
 * Google is configured only when both halves of the credential are present, so a checkout
 * without them boots normally with the Connect button reporting itself unavailable —
 * rather than Better Auth throwing at import time.
 */
const googleProvider =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        google: googleSocialProviderConfig(
          process.env.GOOGLE_CLIENT_ID,
          process.env.GOOGLE_CLIENT_SECRET,
        ),
      }
    : undefined;

export const googleConfigured = Boolean(googleProvider);

/**
 * Self-run Better Auth. Tables live in our schema (see `users`, `sessions`, `accounts`,
 * `verifications`). Public sign-up on this handler stays disabled — accounts are created
 * by `npm run user:create` or by redeeming an invite (`src/lib/auth/invites.ts`), never
 * by `POST /api/auth/sign-up/email` or by Google social sign-in.
 *
 * Google is here for **linking Calendar and Contacts to an existing account**, not for
 * signing in. That takes two independent gates: `emailAndPassword.disableSignUp` (email
 * handler only) and `socialProviders.google.disableSignUp` / `disableImplicitSignUp`
 * (social callback). The Settings UI only calls `linkSocial`, but `/api/auth/sign-in/social`
 * stays reachable on the public auth surface, so the provider flags are what keep it from
 * minting accounts.
 */
export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: "pg",
    schema: {
      user: schema.users,
      session: schema.sessions,
      account: schema.accounts,
      verification: schema.verifications,
    },
  }),
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 16,
  },
  ...(googleProvider ? { socialProviders: googleProvider } : {}),
  user: {
    modelName: "user",
  },
  session: {
    modelName: "session",
  },
  account: {
    modelName: "account",
    /**
     * Link Google onto the existing account instead of minting a second user.
     * Provider `disableSignUp` blocks minting via social; this keeps `linkSocial` from
     * failing when the Google identity is not already on the row.
     *
     * `allowDifferentEmails` is required, not optional tidying: the owner account is
     * provisioned from `AUTH_SEED_EMAIL` (locally `dev@example.com`), which will never
     * match a real Google address. Without it, linking dies with `email_doesn't_match`.
     *
     * Safe here because linking is only ever reached from `linkSocial` by an
     * already-authenticated user deliberately connecting a Google account. Invite-created
     * accounts can link their own Google the same way. Google is not a sign-up path —
     * see `disableSignUp` / `disableImplicitSignUp` on the provider above.
     */
    accountLinking: {
      enabled: true,
      trustedProviders: ["google"],
      allowDifferentEmails: true,
    },
  },
  verification: {
    modelName: "verification",
  },
  advanced: {
    database: {
      // Match existing uuid PKs on users and use UUIDs for auth satellite tables.
      generateId: "uuid",
    },
  },
  plugins: [nextCookies()],
});

export type Session = typeof auth.$Infer.Session;
