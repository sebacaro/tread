'use client';

import { useActionState } from 'react';
import { BrandMark } from '@/components/brand-mark';
import { FIELD, PANEL, PRIMARY, SECONDARY } from '@/components/research/ui';
import { googleLoginAction, guestLoginAction, loginAction, mfaLoginAction } from './actions';

export default function LoginForm({ oauthError, demoEnabled, googleEnabled }: { oauthError?: string; demoEnabled?: boolean; googleEnabled?: boolean }) {
  const [login, formAction, pending] = useActionState(loginAction, undefined);
  const [second, secondAction, secondPending] = useActionState(mfaLoginAction, undefined);
  // Set once the password was right and the admin has a second factor; nothing is signed in yet.
  const challenge = second?.challenge ?? login?.challenge;
  const error = login?.error;

  return (
    <main className="flex min-h-[100dvh] items-center justify-center bg-slate-50 px-4 py-8 text-slate-900">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center justify-center gap-3">
          <BrandMark size={40} />
          <span className="text-xl font-semibold tracking-tight">Tread</span>
        </div>
        <section aria-labelledby="login-heading" className={`${PANEL} p-6 sm:p-8`}>
          <header className="mb-6">
            <h1 id="login-heading" className="text-2xl font-semibold tracking-tight">Inicia sesión</h1>
            <p className="mt-2 text-sm text-slate-600">Accede a tus estudios de investigación y resultados.</p>
          </header>

          {challenge ? (
            <form action={secondAction}>
              <p className="mb-4 text-sm text-slate-600">Ingresa el código de 6 dígitos de tu aplicación de autenticación, o uno de tus códigos de recuperación.</p>
              <input type="hidden" name="challenge" value={challenge} />
              <label className="block text-sm font-medium text-slate-700">
                <span>Código de verificación</span>
                <input
                  name="code"
                  required
                  autoFocus
                  maxLength={32}
                  autoComplete="one-time-code"
                  inputMode="text"
                  spellCheck={false}
                  className={`${FIELD} min-h-11 sm:min-h-10`}
                />
              </label>
              {second?.error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{second.error}</p>}
              <button type="submit" disabled={secondPending} className={`${PRIMARY} mt-6 min-h-11 w-full sm:min-h-10`}>
                {secondPending ? 'Verificando…' : 'Verificar'}
              </button>
              <a href="/login" className="mt-4 block text-center text-sm text-slate-600 underline-offset-4 hover:underline">Volver</a>
            </form>
          ) : (
            <>
              {oauthError && <p role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{oauthError}</p>}
              {demoEnabled && (
                <form action={guestLoginAction} className="mb-4">
                  <button type="submit" className={`${PRIMARY} min-h-11 w-full sm:min-h-10`}>
                    Continuar como invitado
                  </button>
                  <p className="mt-2 text-center text-xs text-slate-500">Entras como lector. No puedes crear, editar ni borrar estudios.</p>
                </form>
              )}
              {googleEnabled && (
                <>
                  <form action={googleLoginAction}>
                    <button type="submit" className={`${SECONDARY} min-h-11 w-full sm:min-h-10`}>
                      Continuar con Google
                    </button>
                  </form>

                  <div className="my-6 flex items-center gap-3 text-xs text-slate-500">
                    <span aria-hidden className="h-px flex-1 bg-slate-200" />
                    <span>O con tu correo</span>
                    <span aria-hidden className="h-px flex-1 bg-slate-200" />
                  </div>
                </>
              )}
              <form action={formAction}>
                <div className="space-y-4">
                  <label className="block text-sm font-medium text-slate-700">
                    <span>
                      Correo electrónico
                    </span>
                    <input
                      type="email"
                      name="email"
                      required
                      autoComplete="email"
                      className={`${FIELD} min-h-11 sm:min-h-10`}
                    />
                  </label>

                  <label className="block text-sm font-medium text-slate-700">
                    <span>
                      Contraseña
                    </span>
                    <input
                      type="password"
                      name="password"
                      required
                      autoComplete="current-password"
                      className={`${FIELD} min-h-11 sm:min-h-10`}
                    />
                  </label>
                </div>

                {error && <p role="alert" className="mt-4 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}

                <button
                  type="submit"
                  disabled={pending}
                  className={`${PRIMARY} mt-6 min-h-11 w-full sm:min-h-10`}
                >
                  {pending ? 'Ingresando…' : 'Ingresar'}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
