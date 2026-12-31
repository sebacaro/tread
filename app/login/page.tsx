import { connection } from 'next/server';
import LoginForm from './login-form';
import { demoGuestEnabled } from '@/lib/demo';
import { googleEnabled } from '@/lib/google-auth';

export const instant = false;

export default async function LoginPage({ searchParams }: {
  searchParams: Promise<{ error?: string }>;
}) {
  await connection();
  const { error } = await searchParams;
  const oauthError = error === 'GoogleMfaRequired'
    ? 'Esta cuenta tiene verificación en dos pasos: ingresa con tu correo, contraseña y código de verificación.'
    : error === 'GoogleAccessDenied' || error === 'AccessDenied'
    ? 'Esta cuenta no está habilitada. Pide a una persona con el rol de Propietario que agregue tu correo y utiliza una cuenta de Google con correo verificado.'
    : error === 'GuestUnavailable'
    ? 'El acceso de invitado no está disponible. Pide a quien administra esta instalación que cargue los datos de demostración.'
    : error ? 'No se pudo ingresar con Google. Intenta de nuevo o utiliza tu correo y contraseña.' : undefined;
  return <LoginForm oauthError={oauthError} demoEnabled={demoGuestEnabled()} googleEnabled={googleEnabled()} />;
}
