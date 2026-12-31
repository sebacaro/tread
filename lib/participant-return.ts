// Where a participant may be sent back after a task: only an address on the origin of
// PARTICIPANT_RETURN_URL, over http or https, without credentials. The share page checks it
// before forwarding return_to, and the tracker repeats the check with the origin the session
// answer gives it, so a return_to typed straight into a prototype address goes nowhere.

/** The configured origin, or null when PARTICIPANT_RETURN_URL is missing or not a plain address. */
export function returnOrigin(env: Record<string, string | undefined> = process.env): string | null {
  try {
    const url = new URL(env.PARTICIPANT_RETURN_URL ?? '');
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The return address to forward, or null. */
export function allowedReturn(value: unknown, env: Record<string, string | undefined> = process.env): string | null {
  const origin = returnOrigin(env);
  if (!origin || typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.origin !== origin) return null;
    return url.href;
  } catch {
    return null;
  }
}
