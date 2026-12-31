'use client';

import { useState } from 'react';
import { FOCUS_RING } from '@/components/research/ui';

export function ReplayToggle({ projectId, enabled, status }: { projectId: string; enabled: boolean; status: string }) {
  const [checked, setChecked] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function change(value: boolean) {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/projects/${projectId}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ replayEnabled: value }),
      });
      if (!response.ok) throw new Error();
      const { project } = await response.json();
      setChecked(project.replayEnabled);
    } catch {
      setError('No se pudo guardar la preferencia. Inténtalo de nuevo.');
    } finally {
      setBusy(false);
    }
  }

  return <div className="border-b border-slate-200 p-4 sm:px-5">
    <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm font-medium">
      <input type="checkbox" role="switch" checked={checked} disabled={busy} onChange={(event) => void change(event.target.checked)} className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`} />
      Grabar sesiones
    </label>
    <p role="status" className="mt-1 text-sm text-slate-600">{busy ? 'Guardando…' : !checked ? 'Desactivado' : status === 'active' ? 'Activado' : 'Activado · en pausa hasta activar el estudio'}. Cada participante debe aceptar la grabación por separado.</p>
    {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
  </div>;
}
