// The demo guest only reads. Public write routes (participant answers, tracker sessions, events and
// recordings) need no sign-in, so a request that carries the guest's sign-in is refused there too:
// the guest can look at a demo study or prototype but never leaves data in it. Anonymous
// participants, who carry no sign-in, are not affected.
import { auth } from '@/auth';
import { isGuestEmail } from '@/lib/demo';

// Auth.js session cookie, plain or chunked, with or without the secure prefixes.
const SESSION_COOKIE = /(?:^|;)\s*(?:__Secure-|__Host-)?authjs\.session-token(?:\.\d+)?=[^;\s]/;

/** Whether a Cookie header carries a sign-in, readable or not. */
export function hasSessionCookie(cookie: string | null | undefined) {
  return SESSION_COOKIE.test(cookie ?? '');
}

/**
 * Who a request carrying this Cookie header is, for the public routes: the demo guest, a sign-in
 * that cannot be read, or anybody else (a team member, or nobody). Auth.js answers null both for
 * no sign-in and for one it cannot read (expired, tampered, or an internal error), and may throw;
 * when a session cookie is there but no session comes back, the request is never anonymous.
 */
export async function requestIdentity(cookie: string | null | undefined): Promise<'guest' | 'unreadable' | 'other'> {
  let session;
  try {
    session = await auth();
  } catch {
    return hasSessionCookie(cookie) ? 'unreadable' : 'other';
  }
  if (session?.user) return isGuestEmail(session.user.email) ? 'guest' : 'other';
  return hasSessionCookie(cookie) ? 'unreadable' : 'other';
}

/** Whether the request is, or may be, the demo guest: an unreadable sign-in counts as the guest. */
export async function fromGuest(cookie: string | null | undefined) {
  return await requestIdentity(cookie) !== 'other';
}

const REFUSALS = {
  guest: { error: 'guest_read_only', message: 'La cuenta de invitado de la demo solo puede mirar: no guarda respuestas ni sesiones.' },
  unreadable: { error: 'session_unreadable', message: 'No se pudo leer tu sesión de Tread: cierra sesión o usa una ventana privada para participar.' },
};

/**
 * The 403 a guest, or an unreadable sign-in, gets from a public write route; null for anybody else.
 * A route that only deletes data (withdrawing a recording) passes allowUnreadable: refusing an
 * expired sign-in there would only keep a participant's recording.
 */
export async function refuseGuest(request: Pick<Request, 'headers'>, { allowUnreadable = false } = {}) {
  const identity = await requestIdentity(request.headers.get('cookie'));
  if (identity === 'other' || (allowUnreadable && identity === 'unreadable')) return null;
  return Response.json(REFUSALS[identity], { status: 403, headers: { 'Cache-Control': 'no-store' } });
}
