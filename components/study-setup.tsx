'use client';
import { useState, type ReactNode } from 'react';
import type { TaskDefinition } from '@/lib/study-protocol';
import { buildStudyPrompt } from '@/lib/study-prompt';
import { FIELD, PRIMARY, SECONDARY } from '@/components/research/ui';
import { prototypeUrl as checkPrototypeUrl } from '@/lib/prototype-url';

export function requestError(status: number, fallback: string) {
  return status === 401 ? 'Tu sesión venció. Inicia sesión de nuevo; conserva este formulario para no perder lo escrito.'
    : status === 403 ? 'No tienes permiso para realizar este cambio.' : fallback;
}

export function StudySetup({ projectId, tasks, prototypeUrl, observed, children, screenControls }: {
  projectId: string; tasks: TaskDefinition[]; prototypeUrl: string | null; observed: boolean; children: ReactNode; screenControls: ReactNode;
}) {
  const [campaign, setCampaign] = useState<{expiresAt: string; admittedCount: number; maxAdmissions: number; reservedBytes: number; bytesUsed: number; bytesBudget: number} | null>(null);
  const [reasons, setReasons] = useState<{reason: string; count: number}[]>([]);
  async function campaignAction(action: 'renew' | 'revoke') {
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/projects/${projectId}/participant-links`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
      if (!response.ok) throw new Error(requestError(response.status, 'No se pudo actualizar la campaña.'));
      const data = await response.json(); setCampaign(data.campaign); setCopiedLink(false);
      setMessage(action === 'revoke' ? 'Campaña revocada. Las sesiones admitidas continúan.' : 'Campaña renovada. Copia y comparte el nuevo enlace.');
    } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo actualizar la campaña.'); }
    finally { setBusy(false); }
  }
  const [url, setUrl] = useState(prototypeUrl ?? '');
  const [savedUrl, setSavedUrl] = useState(prototypeUrl ?? '');
  const [urlError, setUrlError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState('');
  const taskText = JSON.stringify(tasks);
  const [copiedLink, setCopiedLink] = useState(false);
  const [fallback, setFallback] = useState('');
  let testUrl = '';
  try {
    const parsed = new URL(savedUrl);
    if (['http:', 'https:'].includes(parsed.protocol)) {
      parsed.searchParams.set('test', '1');
      testUrl = parsed.toString();
    }
  } catch { /* The saved URL may be empty. */ }
  async function copy(kind: 'prompt' | 'link') {
    setBusy(true); setError(''); setMessage(''); setFallback('');
    const content = (async () => {
      const response = await fetch(kind === 'prompt' ? `/api/projects/${projectId}` : `/api/projects/${projectId}/participant-links?label=participante`, { cache: 'no-store', ...(kind === 'link' ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'copy' }) } : {}) });
      if (!response.ok) throw new Error(requestError(response.status, 'No se pudo preparar el contenido. Inténtalo de nuevo.'));
      const data = await response.json();
      if (kind === 'link') { setCampaign(data.campaign); setReasons(data.reasons ?? []); }
      return new Blob([kind === 'prompt' ? buildStudyPrompt(tasks, data.snippet) : data.url], { type: 'text/plain' });
    })();
    try {
      // Safari needs the clipboard call during the click, before the fetch resolves.
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': content })]);
      } else {
        await navigator.clipboard.writeText(await (await content).text());
      }
      if (kind === 'link') setCopiedLink(true);
      else setCopiedPrompt(taskText);
      setMessage(kind === 'prompt' ? 'Prompt copiado con las tareas guardadas.' : 'Enlace para participantes copiado.');
    } catch {
      try {
        setFallback(await (await content).text());
        setError('No se pudo copiar. Selecciona el texto y cópialo manualmente.');
      } catch (e) {
        setError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'No se pudo preparar el contenido. Revisa tu conexión.');
      }
    }
    finally { setBusy(false); }
  }
  return <div className="space-y-4">
    <h3 className="text-base font-semibold">Prepara tu estudio en 4 pasos</h3>
    <ol className="space-y-4 text-sm">
      <li className="space-y-3 rounded-lg bg-slate-50 p-3">
        <strong>1. Define y guarda las tareas</strong>
        <span className="block text-slate-600">{tasks.length ? 'Listo' : 'Pendiente'}</span>
        {children}
      </li>
      <li className="space-y-3 rounded-lg bg-slate-50 p-3">
        <strong>2. Copia el prompt e integra el prototipo en Claude</strong>
        <span className="block text-slate-600">{copiedPrompt === taskText ? 'Listo' : 'Pendiente'}</span>
        <button type="button" className={SECONDARY} disabled={busy || !tasks.length} aria-describedby="prompt-help" onClick={() => copy('prompt')}>Copiar prompt para Claude</button>
        <p id="prompt-help" className="text-sm text-slate-600">{!tasks.length ? 'Guarda las tareas primero' : copiedPrompt === taskText ? 'Pega el prompt en Claude y vuelve' : 'El prompt usa las tareas guardadas. Guarda los cambios antes de copiarlo.'}</p>
      </li>
      <li className="space-y-3 rounded-lg bg-slate-50 p-3">
        <strong>3. Guarda la URL y abre tu prototipo</strong>
        <span className="block text-slate-600">{testUrl && observed ? 'Listo' : 'Pendiente'}</span>
        <label className="block text-sm font-medium">URL del prototipo
          <input type="url" value={url} onChange={e => setUrl(e.target.value)} placeholder="https://" className={FIELD} aria-invalid={!!urlError} aria-describedby={urlError ? 'prototype-url-error' : undefined} />
        </label>
        {urlError && <p id="prototype-url-error" role="alert" className="text-sm text-rose-700">{urlError}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className={PRIMARY} onClick={async () => {
            setUrlError(''); setMessage('');
            const checked = checkPrototypeUrl(url);
            if (!checked) { setUrlError('Escribe una URL completa que empiece con http:// o https://, sin usuario ni contraseña.'); return; }
            const parsed = new URL(checked);
            setBusy(true);
            try {
              const response = await fetch(`/api/projects/${projectId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prototypeUrl: parsed.toString() }) });
              if (!response.ok) throw new Error(requestError(response.status, 'No se pudo guardar la URL. Inténtalo de nuevo.'));
              setSavedUrl(parsed.toString()); setMessage('URL guardada.');
            } catch (e) { setUrlError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'No se pudo guardar la URL. Inténtalo de nuevo.'); }
            finally { setBusy(false); }
          }}>Guardar URL</button>
        </div>
        {testUrl && <a className={SECONDARY} href={testUrl} target="_blank" rel="noopener noreferrer">Abrir mi prototipo<span className="sr-only"> (pestaña nueva)</span></a>}
        {screenControls}
      </li>
      <li className="space-y-3 rounded-lg bg-slate-50 p-3">
        <strong>4. Copia el enlace y compártelo</strong>
        <span className="block text-slate-600">{copiedLink ? 'Listo' : 'Pendiente'}</span>
        <button type="button" disabled={busy || !savedUrl || !tasks.length} className={SECONDARY} onClick={() => copy('link')}>Copiar enlace para participantes</button>
        {campaign && <div className="space-y-2">
          <p>Vence: {new Date(campaign.expiresAt).toLocaleDateString()}. Admisiones: {campaign.admittedCount}/{campaign.maxAdmissions}. Bytes: {campaign.bytesUsed.toLocaleString()}/{campaign.bytesBudget.toLocaleString()} (reservados: {campaign.reservedBytes.toLocaleString()}).</p>
          <button type="button" disabled={busy} className={SECONDARY} onClick={() => campaignAction('renew')}>Renovar campaña</button>
          <button type="button" disabled={busy} className={SECONDARY} onClick={() => campaignAction('revoke')}>Revocar campaña</button>
        </div>}
        {reasons.map(item => <p key={item.reason} className="text-sm text-amber-800">{item.reason}: {item.count} sesiones</p>)}
      </li>
    </ol>
    {message && <p role="status" className="text-sm text-slate-600">{message}</p>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {fallback && <label className="block text-sm font-medium">Texto para copiar manualmente
      <textarea readOnly rows={8} value={fallback} onFocus={e => e.currentTarget.select()} className={FIELD} />
    </label>}
  </div>;
}
