/**
 * Google social-provider options for Better Auth.
 *
 * Kept as a pure builder so the signup-closed flags can be unit-tested without importing
 * the Better Auth singleton (which pulls in the database).
 */

const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/contacts.readonly",
] as const;

export type GoogleSocialProviderConfig = {
  clientId: string;
  clientSecret: string;
  scope: string[];
  accessType: "offline";
  prompt: "consent";
  disableSignUp: true;
  disableImplicitSignUp: true;
};

/**
 * The options object Better Auth mounts under `socialProviders.google`.
 *
 * `disableSignUp` / `disableImplicitSignUp` are the invite gate for social: without them,
 * `POST /api/auth/sign-in/social` creates accounts. Email `disableSignUp` does not apply.
 */
export function googleSocialProviderConfig(
  clientId: string,
  clientSecret: string,
): GoogleSocialProviderConfig {
  return {
    clientId,
    clientSecret,
    // A fresh mutable copy: Better Auth types `scope` as `string[]`, which a readonly
    // tuple does not satisfy.
    scope: [...GOOGLE_SCOPES],
    /**
     * Both of these are load-bearing. Without `accessType: "offline"` Google returns
     * no refresh token at all, and sync dies silently about an hour after linking —
     * the failure looks like "it worked yesterday" rather than like a config error.
     * `prompt: "consent"` forces the refresh token to be re-issued on a re-link,
     * which Google otherwise only sends on the *first* consent for an account.
     */
    accessType: "offline",
    prompt: "consent",
    disableSignUp: true,
    disableImplicitSignUp: true,
  };
}
