// Google sign-in is offered only when both credentials are set; otherwise email and password only.
export function googleEnabled(env: Record<string, string | undefined> = process.env) {
  return Boolean(env.AUTH_GOOGLE_ID?.trim() && env.AUTH_GOOGLE_SECRET?.trim());
}
