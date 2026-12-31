import { isIP } from 'node:net';

/**
 * The address rate limits are keyed on.
 *
 * X-Forwarded-For is trusted only where a proxy controls it: on Vercel, which replaces the header
 * with the address it saw, or with TRUST_PROXY=true, set by a self-hosted install whose reverse
 * proxy appends that address. The last entry is then the only one a client cannot forge. Anywhere
 * else Next.js passes on whatever the client sent, so the header is ignored and every request
 * shares one 'unknown' budget: a client cannot pick a fresh address per request.
 *
 * IPv6 addresses count by /64, the block one subscriber usually gets, so a single host cannot
 * spread its requests over 2^64 addresses. IPv4-mapped IPv6 counts as the IPv4 address.
 */
export function clientIp(headers: Pick<Headers, 'get'>, env: Record<string, string | undefined> = process.env) {
  if (env.VERCEL !== '1' && env.TRUST_PROXY !== 'true') {
    warnSharedBudget(env);
    return 'unknown';
  }
  const entries = headers.get('x-forwarded-for')?.split(',').map((entry) => entry.trim()).filter(Boolean);
  return rateLimitAddress(entries?.at(-1) ?? '');
}

let warned = false;

// Said once per process in production, so an operator behind a proxy who has not set TRUST_PROXY
// (or a Vercel project that does not expose its system variables) learns why sign-in answers 429.
function warnSharedBudget(env: Record<string, string | undefined>) {
  if (warned || env.NODE_ENV !== 'production') return;
  warned = true;
  console.warn(
    'Rate limits: X-Forwarded-For is ignored because this is not Vercel (VERCEL=1) and TRUST_PROXY is not true, '
      + 'so every visitor shares one per-address budget. Behind a reverse proxy that appends the client address, set TRUST_PROXY=true.',
  );
}

/** An IPv4 address as it is, an IPv6 address as its /64 prefix, anything else as 'unknown'. */
export function rateLimitAddress(value: string): string {
  const address = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value;
  const version = isIP(address);
  if (version === 4) return address;
  if (version !== 6) return 'unknown';
  const groups = ipv6Groups(address);
  if (!groups) return 'unknown';
  // ::ffff:a.b.c.d is an IPv4 client seen through a dual-stack socket.
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255].join('.');
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

// The eight 16-bit groups of a valid IPv6 address (isIP checked it), zone id dropped.
function ipv6Groups(address: string): number[] | null {
  let text = address.split('%')[0].toLowerCase();
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted[1].split('.').map(Number);
    text = `${text.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = tail === undefined ? [] : tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array(fill).fill('0'), ...right].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null;
}
