'use client';

import { useRouter } from 'next/navigation';
import { useActionState, type ReactNode } from 'react';
import { FIELD, PRIMARY } from '@/components/research/ui';
import { confirmEnrollmentAction } from './actions';

export function EnrollForm({ qr, secret }: { qr: ReactNode; secret: string }) {
  const [state, action, pending] = useActionState(confirmEnrollmentAction, undefined);
  const router = useRouter();

  if (state?.recoveryCodes) {
    return (
      <div className="space-y-4">
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">La verificación en dos pasos quedó activa.</p>
        <div>
          <h3 className="font-semibold">Códigos de recuperación</h3>
          <p className="mt-1 text-sm text-slate-600">
            Guárdalos ahora en un gestor de contraseñas o en papel. Cada uno sirve una sola vez si pierdes tu aplicación y no se vuelven a mostrar.
          </p>
          <ul className="mt-3 grid grid-cols-1 gap-2 font-mono text-sm sm:grid-cols-2">
            {state.recoveryCodes.map((code) => <li key={code} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 tabular-nums">{code}</li>)}
          </ul>
        </div>
        <p className="text-sm text-slate-600">Al continuar se cierra esta sesión: ingresa de nuevo con tu correo, contraseña y un código. Con la verificación activa, Google deja de servir para esta cuenta.</p>
        <button type="button" onClick={() => router.refresh()} className={`${PRIMARY} min-h-11 sm:min-h-10`}>Ya los guardé</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 sm:flex-row">
      {qr}
      <form action={action} className="min-w-0 flex-1 space-y-3">
        <p className="text-sm text-slate-600">Escanea el código con tu aplicación de autenticación. Si no puedes, ingresa esta clave a mano:</p>
        <p className="font-mono text-sm break-all select-all text-slate-900">{secret.match(/.{1,4}/g)?.join(' ')}</p>
        <label className="block text-sm font-medium text-slate-700">
          Código de 6 dígitos
          <input name="code" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} className={`${FIELD} min-h-11 sm:min-h-10`} />
        </label>
        {state?.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{state.error}</p>}
        <button disabled={pending} className={`${PRIMARY} min-h-11 sm:min-h-10`}>{pending ? 'Verificando…' : 'Activar'}</button>
      </form>
    </div>
  );
}
