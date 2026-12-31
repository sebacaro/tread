/**
 * The Auth.js secret, read as Auth.js reads it: AUTH_SECRET, or the legacy NEXTAUTH_SECRET.
 * Everything Tread derives from it (MFA challenges, rate limit keys) uses this one helper.
 */
export function authSecret(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.AUTH_SECRET || env.NEXTAUTH_SECRET || undefined;
}
