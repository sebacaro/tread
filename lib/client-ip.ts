/**
 * The address rate limits are keyed on. A trusted reverse proxy appends the address it saw to
 * X-Forwarded-For (Vercel replaces the header with that one address), so the last entry is the
 * only one a client cannot forge. Self-hosted installs must run behind such a proxy: without
 * one, Next.js passes on whatever the client sent.
 */
export function clientIp(headers: Pick<Headers, 'get'>) {
  const entries = headers.get('x-forwarded-for')?.split(',').map((entry) => entry.trim()).filter(Boolean);
  return entries?.at(-1) || 'unknown';
}
