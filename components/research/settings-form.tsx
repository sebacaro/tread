'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { contrast, DEVICE_LABELS, DEVICES, MAX_QUOTA, safeRedirect, type Device, type Language, type Settings } from '@/lib/research/settings';
import { api } from './shared';
import { FIELD, FOCUS_RING, PANEL, PRIMARY, QUIET } from './ui';

const LABEL = 'block text-sm font-medium text-slate-800';
const HELP = 'mt-1 block text-sm font-normal text-slate-600';
const DEFAULT_COLOR = '#1d4ed8';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className={`${PANEL} space-y-4 p-5 sm:p-6`}>
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function SettingsForm({ studyId, settings, admitted }: { studyId: string; settings: Settings; admitted: number }) {
  const router = useRouter();
  const [quota, setQuota] = useState(settings.quota ? String(settings.quota) : '');
  const [redirectUrl, setRedirectUrl] = useState(settings.redirectUrl ?? '');
  const [devices, setDevices] = useState<Device[]>(settings.devices ?? [...DEVICES]);
  const [color, setColor] = useState(settings.color ?? '');
  const [logo, setLogo] = useState(settings.logo ?? '');
  const [language, setLanguage] = useState<Language>(settings.language ?? 'es');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const redirectProblem = redirectUrl.trim() && !safeRedirect(redirectUrl.trim());

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const upload = (file: File) => run(async () => {
    const body = new FormData();
    body.set('image', file);
    const { image } = await api<{ image: string }>(`/api/research/studies/${studyId}/images`, 'POST', body);
    setLogo(image);
    setMessage('Logo subido. Guarda para aplicarlo.');
  });

  const save = () => run(async () => {
    // Absent means unrestricted or default, so nothing is stored for those.
    const next: Settings = {
      ...(quota ? { quota: Number(quota) } : {}),
      ...(redirectUrl.trim() ? { redirectUrl: redirectUrl.trim() } : {}),
      ...(devices.length < DEVICES.length ? { devices } : {}),
      ...(color ? { color } : {}),
      ...(logo ? { logo } : {}),
      ...(language === 'en' ? { language } : {}),
    };
    await api(`/api/research/studies/${studyId}/settings`, 'PUT', next);
    router.refresh();
    setMessage('Ajustes guardados. Ya se aplican.');
  });

  return (
    <form className="mx-auto max-w-2xl space-y-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="text-sm text-slate-600">Los ajustes se aplican al guardar, sin volver a publicar.</p>

      <Section title="Participación">
        <label className={LABEL}>
          Cupo de participantes
          <input type="number" inputMode="numeric" min={1} max={MAX_QUOTA} step={1} value={quota} onChange={(event) => setQuota(event.target.value)} placeholder="Sin límite" className={`${FIELD} max-w-48`} />
          <span className={HELP}>Cuenta a cada persona que comienza, termine o no. Las sesiones de prueba no cuentan. Van {admitted}.</span>
        </label>
        <fieldset>
          <legend className={LABEL}>Dispositivos permitidos</legend>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {DEVICES.map((device) => (
              <label key={device} className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" checked={devices.includes(device)} className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`}
                  onChange={(event) => setDevices(DEVICES.filter((item) => item === device ? event.target.checked : devices.includes(item)))} />
                {DEVICE_LABELS[device]}
              </label>
            ))}
          </div>
          {devices.length === 0 && <p role="alert" className="mt-1 text-sm text-rose-700">Deja al menos un dispositivo.</p>}
        </fieldset>
        <label className={LABEL}>
          Redirección al terminar <span className="font-normal text-slate-600">(opcional)</span>
          <input type="url" value={redirectUrl} maxLength={2000} onChange={(event) => setRedirectUrl(event.target.value)} placeholder="https://panel.example.com/completado" autoComplete="off" aria-invalid={!!redirectProblem} className={FIELD} />
          <span className={HELP}>Solo https y un dominio público. Quien queda descartado por las reglas no es redirigido.</span>
          {redirectProblem && <span role="alert" className="mt-1 block text-sm font-normal text-rose-700">Esta dirección no está permitida.</span>}
        </label>
      </Section>

      <Section title="Apariencia e idioma">
        <label className={LABEL}>
          Idioma del estudio
          <select value={language} onChange={(event) => setLanguage(event.target.value as Language)} className={`${FIELD} max-w-48`}>
            <option value="es">Español</option>
            <option value="en">English</option>
          </select>
          <span className={HELP}>Cambia botones y avisos del participante. Tus preguntas se muestran como las escribiste.</span>
        </label>
        <div>
          <p className={LABEL}>Color de marca</p>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <input type="color" aria-label="Color de marca" value={color || DEFAULT_COLOR} onChange={(event) => setColor(event.target.value)} className={`h-10 w-16 cursor-pointer rounded-lg border border-slate-400 bg-white p-1 ${FOCUS_RING}`} />
            <code className="text-sm text-slate-700">{color || 'Azul por defecto'}</code>
            {color && <button type="button" onClick={() => setColor('')} className={QUIET}>Quitar color</button>}
          </div>
          {color && contrast(color, '#ffffff') < 3 && <p className="mt-1 text-sm text-amber-800">Es muy claro: el botón y la barra de avance se verán poco sobre fondo blanco.</p>}
        </div>
        <div>
          <p className={LABEL}>Logo</p>
          {logo && <img src={`/api/research/images/${logo}`} alt="Logo actual" className="mt-2 h-12 w-auto max-w-56 rounded border border-slate-200 bg-white object-contain p-1" />}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <input type="file" aria-label="Subir logo" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy}
              onChange={(event) => { const file = event.target.files?.[0]; if (file) void upload(file); event.target.value = ''; }}
              className="max-w-full text-sm file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:text-sm file:font-medium" />
            {logo && <button type="button" onClick={() => setLogo('')} className={QUIET}>Quitar logo</button>}
          </div>
          <p className={HELP}>PNG, JPEG, WebP o GIF, hasta 4 MB.</p>
        </div>
      </Section>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy || !!redirectProblem || devices.length === 0} className={PRIMARY}>{busy ? 'Guardando…' : 'Guardar ajustes'}</button>
        <p aria-live="polite" className={`text-sm ${error ? 'text-rose-700' : 'text-emerald-800'}`}>{error || message}</p>
      </div>
    </form>
  );
}
