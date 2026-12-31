import { connection } from 'next/server';
import { Badge, DANGER, FIELD, PAGE, PANEL, PRIMARY, SECONDARY } from '@/components/research/ui';
import { loadEncryptionKey } from '@/lib/mfa/crypto';
import { requirePageRole } from '@/lib/page-access';
import { mfaForcedForOwners, pendingEnrollment } from '@/lib/mfa/service';
import { getMfa } from '@/lib/mfa/store';
import { disableMfaAction, startEnrollmentAction } from './actions';
import { EnrollForm } from './enroll-form';
import { QrCode } from './qr-code';

export const instant = false;

const errors: Record<string, string> = {
  code: 'Código incorrecto o vencido.',
  config: 'La verificación en dos pasos no está configurada en este entorno (falta MFA_ENCRYPTION_KEY).',
};

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ error?: string; success?: string }> }) {
  await connection();
  const { id, email = '' } = await requirePageRole('owner');
  const params = await searchParams;
  let configured = true;
  try { loadEncryptionKey(); } catch { configured = false; }

  const row = configured ? await getMfa(id) : undefined;
  const enabled = Boolean(row?.enabledAt);
  const enrollment = configured ? await pendingEnrollment(id, email) : null;

  return (
    <div className={`${PAGE} max-w-3xl space-y-6 py-8 text-slate-900`}>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Seguridad de la cuenta</h1>
        <p className="mt-1 text-sm text-slate-600">
          Verificación en dos pasos con una aplicación de autenticación. Se pide al ingresar con correo y contraseña.
        </p>
      </header>
      {params.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{Object.hasOwn(errors, params.error) ? errors[params.error] : 'No se pudo realizar el cambio.'}</p>}
      {params.success && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">Verificación en dos pasos desactivada.</p>}
      {!configured && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{errors.config}</p>}

      <section aria-labelledby="mfa-heading" className={`${PANEL} space-y-4 p-4 sm:p-5`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="mfa-heading" className="font-semibold">Aplicación de autenticación</h2>
          <Badge tone={enabled ? 'success' : 'neutral'}>{enabled ? 'Activa' : 'No activa'}</Badge>
        </div>
        {/* auth.ts refuses Google sign-in for an enrolled account: Google cannot vouch for Tread's second factor. */}
        <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {enabled
            ? 'Mientras esté activa, esta cuenta no puede ingresar con Google: solo con correo, contraseña y código (o un código de recuperación).'
            : 'Al activarla, esta cuenta deja de poder ingresar con Google: desde entonces solo entra con correo, contraseña y código (o un código de recuperación). Una cuenta agregada desde Cuentas no tiene contraseña: antes de activarla, asígnale una con npm run create-admin.'}
        </p>
        {mfaForcedForOwners() && !enabled && (
          <p className="text-sm text-amber-800">Es obligatoria para propietarios: sin ella no puedes ingresar con contraseña.</p>
        )}

        {enrollment && (
          <div className="space-y-3 border-t border-slate-200 pt-4">
            <h3 className="font-semibold">{enabled ? 'Nueva aplicación' : 'Activar verificación en dos pasos'}</h3>
            <EnrollForm qr={<QrCode text={enrollment.uri} />} secret={enrollment.secret} />
            {enabled && <p className="text-xs text-slate-500">Mientras no confirmes, sigue valiendo tu aplicación actual.</p>}
          </div>
        )}

        {configured && !enabled && !enrollment && (
          <form action={startEnrollmentAction}>
            <button className={`${PRIMARY} min-h-11 sm:min-h-10`}>Configurar</button>
          </form>
        )}

        {enabled && (
          <div className="space-y-4 border-t border-slate-200 pt-4">
            <p className="text-sm text-slate-600">
              Activa desde {row?.enabledAt?.toLocaleDateString('es', { timeZone: 'UTC' })}. Códigos de recuperación disponibles: <strong>{row?.recoveryHashes.length ?? 0}</strong>.
            </p>
            <p className="text-sm text-slate-600">Para volver a configurarla o desactivarla, confirma con un código vigente de tu aplicación (o uno de recuperación).</p>
            <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
              <label className="block text-sm font-medium text-slate-700">
                Código
                <input name="code" required autoComplete="one-time-code" maxLength={32} spellCheck={false} className={`${FIELD} min-h-11 sm:min-h-10`} />
              </label>
              <button formAction={startEnrollmentAction} className={`${SECONDARY} min-h-11 sm:min-h-10`}>Volver a configurar</button>
              <button formAction={disableMfaAction} className={`${DANGER} min-h-11 sm:min-h-10`}>Desactivar</button>
            </form>
          </div>
        )}
      </section>
    </div>
  );
}
