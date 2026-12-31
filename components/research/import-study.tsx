'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Modal } from './modal';
import { api } from './shared';
import { FIELD, LINK, PRIMARY, QUIET, SECONDARY } from './ui';

/** Importa una encuesta de Investigación. El estudio queda en borrador. */
export function ImportResearchStudy() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    setPending(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/research/studies/import', 'POST', fields);
      setOpen(false);
      setPending(false);
      router.push(`/research/${id}`);
    } catch (cause) {
      setError((cause as Error).message);
      setPending(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={SECONDARY}>Importar encuesta</button>
      {open && (
        <Modal title="Importar encuesta" onClose={() => setOpen(false)}>
          <form onSubmit={onSubmit} className="space-y-5">
            <p className="text-sm text-slate-600">
              Sube el CSV o el JSON de la encuesta. Tread crea un borrador en Investigación y no lo publica.
            </p>
            <p className="text-sm">
              <a href="/plantilla-encuesta-investigacion.csv" download className={LINK}>Descargar plantilla CSV</a>
            </p>
            <label className="block text-sm font-medium text-slate-800">
              Nombre del estudio
              <input name="title" required maxLength={500} autoFocus autoComplete="off" placeholder="Ej.: Pedido en la tienda…" className={FIELD} />
            </label>
            <label className="block text-sm font-medium text-slate-800">
              Archivo
              <input name="file" type="file" required accept=".csv,.json,text/csv,application/json" className={FIELD} />
            </label>
            {error && <p role="alert" className="text-sm break-words text-rose-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className={QUIET}>Cancelar</button>
              <button type="submit" disabled={pending} className={PRIMARY}>{pending ? 'Importando…' : 'Importar borrador'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
