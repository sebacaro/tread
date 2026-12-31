// The one rule for a prototype address, wherever it comes in (project creation and editing, the
// MCP tools, the seed) or goes out (the participant redirect, moderator links, research
// prototype blocks). Participants are sent to it, so it must be a plain web address: http or
// https, and no user name or password, which would travel with every participant link.
export const MAX_PROTOTYPE_URL_LENGTH = 2048;

/** The normalized address, or null when participants must not be sent there. */
export function prototypeUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_PROTOTYPE_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !url.hostname) return null;
  return url.href;
}

export const PROTOTYPE_URL_ERROR = 'The prototype URL must be an http or https address without a user name or password.';
