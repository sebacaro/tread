import { CredentialsSignin } from 'next-auth';

/**
 * Thrown by authorize when the password was right but a code is still needed. It is an Auth.js
 * credentials error, so no session or cookie is created. The signed challenge travels on the error
 * object only (the server action reads it); Auth.js puts just `code` in a redirect URL.
 */
export class MfaRequired extends CredentialsSignin {
  challenge: string;

  constructor(challenge: string) {
    super();
    this.code = 'mfa_required';
    this.challenge = challenge;
  }
}

/** The challenge of an MfaRequired error, read without depending on class identity across bundles. */
export function mfaChallengeOf(error: unknown): string | null {
  const { code, challenge } = (error ?? {}) as { code?: unknown; challenge?: unknown };
  return code === 'mfa_required' && typeof challenge === 'string' ? challenge : null;
}
