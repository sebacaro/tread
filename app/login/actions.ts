'use server';

import { AuthError } from 'next-auth';
import { signIn } from '@/auth';
import { mfaChallengeOf } from '@/lib/mfa/errors';
import { redirect } from 'next/navigation';

export type LoginState = { error?: string; challenge?: string };

// One message for every way the second step can fail: wrong, reused or expired code, limits, anything else.
// (A 'use server' file may only export async functions, so this stays private.)
const MFA_ERROR = 'Código incorrecto o vencido. Si el problema continúa, vuelve a ingresar tu contraseña.';

export async function guestLoginAction() {
  const { demoGuestEnabled } = await import('@/lib/demo');
  if (!demoGuestEnabled()) redirect('/login');
  try {
    await signIn('guest', { redirectTo: '/' });
  } catch (error) {
    if (error instanceof AuthError) redirect('/login?error=GuestUnavailable');
    throw error;
  }
}

export async function googleLoginAction() {
  const { googleEnabled } = await import('@/lib/google-auth');
  if (!googleEnabled()) redirect('/login');
  try {
    await signIn('google', { redirectTo: '/' });
  } catch (error) {
    if (error instanceof AuthError) redirect('/login?error=GoogleSignIn');
    throw error;
  }
}

export async function loginAction(_prevState: LoginState | undefined, formData: FormData): Promise<LoginState | undefined> {
  try {
    await signIn('credentials', {
      email: formData.get('email'),
      password: formData.get('password'),
      redirectTo: '/',
    });
    return undefined;
  } catch (error) {
    // Right password, code still missing: no session exists yet, only a signed five-minute challenge.
    const challenge = mfaChallengeOf(error);
    if (challenge) return { challenge };
    if (error instanceof AuthError) {
      return { error: 'Correo o contraseña incorrectos.' };
    }
    throw error;
  }
}

export async function mfaLoginAction(_prevState: LoginState | undefined, formData: FormData): Promise<LoginState | undefined> {
  const challenge = formData.get('challenge');
  try {
    await signIn('credentials', { mfaToken: challenge, mfaCode: formData.get('code'), redirectTo: '/' });
    return undefined;
  } catch (error) {
    if (error instanceof AuthError) {
      return { error: MFA_ERROR, challenge: typeof challenge === 'string' ? challenge : undefined };
    }
    throw error;
  }
}
