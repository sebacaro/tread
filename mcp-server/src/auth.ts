import { apiBaseUrl, requireSecureBase, untrustedText } from './safety.js';

function responseCookies(response: Response) {
  const cookies = new Map<string, string>();
  for (const header of response.headers.getSetCookie()) {
    const pair = header.split(';', 1)[0];
    const separator = pair.indexOf('=');
    if (separator > 0) cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1));
  }
  return cookies;
}

function cookieHeader(cookies: Map<string, string>) {
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
}

export function createTreadRequest(rawBase: string) {
  const url = apiBaseUrl(rawBase, 'TREAD_API_BASE');
  const base = url.href.replace(/\/+$/, '');
  let cookiePromise: Promise<string> | undefined;

  async function login() {
    const email = process.env.TREAD_ADMIN_EMAIL;
    const password = process.env.TREAD_ADMIN_PASSWORD;
    if (!email?.trim() || !password) {
      throw new Error('Set TREAD_ADMIN_EMAIL and TREAD_ADMIN_PASSWORD to your admin credentials.');
    }

    const csrfResponse = await fetch(`${base}/api/auth/csrf`, {
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    if (!csrfResponse.ok) {
      await csrfResponse.body?.cancel();
      throw new Error(`Tread auth CSRF request returned HTTP ${csrfResponse.status}`);
    }
    const csrfToken = (await csrfResponse.json())?.csrfToken;
    if (typeof csrfToken !== 'string' || !csrfToken) {
      throw new Error('Tread auth CSRF response is missing csrfToken');
    }
    const cookies = responseCookies(csrfResponse);
    const response = await fetch(`${base}/api/auth/callback/credentials`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: cookieHeader(cookies) },
      body: new URLSearchParams({ email, password, csrfToken, json: 'true' }),
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
    });
    const newCookies = responseCookies(response);
    await response.body?.cancel();
    const hasSession = [...newCookies].some(([name, value]) =>
      /^(?:__Secure-|__Host-)?authjs\.session-token(?:\.\d+)?$/.test(name) && value.length > 0);
    if (response.status >= 400 || !hasSession) {
      throw new Error('Login failed — check TREAD_ADMIN_EMAIL/TREAD_ADMIN_PASSWORD');
    }
    for (const [name, value] of newCookies) cookies.set(name, value);
    return cookieHeader(cookies);
  }

  function getCookies() {
    return cookiePromise ??= login().catch((error: unknown) => {
      cookiePromise = undefined;
      throw error;
    });
  }

  return async function requestJson(path: string, init: RequestInit = {}) {
    // Checked per request, not at start: the research tools may use another base.
    requireSecureBase(url, 'TREAD_API_BASE', 'the admin password and session cookie');
    async function request(cookie: string) {
      const headers = new Headers(init.headers);
      headers.set('Cookie', cookie);
      return fetch(`${base}${path}`, {
        ...init, headers,
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    }

    const session = getCookies();
    let response = await request(await session);
    if (response.status === 401) {
      await response.body?.cancel();
      // A delayed 401 from the old session must reuse any renewal already in progress.
      if (cookiePromise === session) cookiePromise = undefined;
      response = await request(await getCookies());
    }
    if (!response.ok) {
      throw new Error(`Tread API returned HTTP ${response.status}: ${untrustedText(await response.text())}`);
    }
    return response.json();
  };
}
