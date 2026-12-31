'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { errorText } from '@/components/error-text';
import { Modal } from '@/components/research/modal';
import { FIELD, PRIMARY, QUIET } from '@/components/research/ui';

const STUDY_TYPES = [
  ['task', 'Prueba con tareas', 'La persona completa actividades dentro del prototipo.'],
  ['first_click', 'Prueba de primer clic', 'Importa dónde toca primero.'],
];

export function NewStudyModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setPending(true);
    setError(null);
    try {
      const res = await fetch('/api/projects', { method: 'POST', body: new FormData(e.currentTarget) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'No se pudo crear el estudio');
      setOpen(false);
      formRef.current?.reset();
      router.refresh();
    } catch (err) {
      setError(errorText(err, 'No se pudo crear el estudio. Inténtalo de nuevo.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={PRIMARY}>Nuevo estudio</button>

      {open && (
        <Modal title="Nuevo estudio" onClose={() => setOpen(false)}>
          <form ref={formRef} onSubmit={onSubmit} className="space-y-5">
            <label className="block text-sm font-medium text-slate-800">
              Nombre del estudio
              <input name="name" required autoFocus autoComplete="off" placeholder="Ej.: Flujo de pago…" className={FIELD} />
            </label>

            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-slate-800">Tipo de estudio</legend>
              {STUDY_TYPES.map(([value, name, description]) => (
                <label key={value} className="flex cursor-pointer gap-3 rounded-lg border border-slate-300 p-3 has-checked:border-blue-600 has-checked:bg-blue-50 has-focus-visible:outline-2 has-focus-visible:outline-blue-600">
                  <input type="radio" name="study_type" value={value} defaultChecked={value === 'task'} className="mt-1 accent-blue-600" />
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium text-slate-900">{name}</span>
                    <span className="block text-slate-600">{description}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            <label className="block text-sm font-medium text-slate-800">
              Captura del prototipo <span className="font-normal text-slate-600">(opcional)</span>
              <input
                name="screenshot"
                type="file"
                accept="image/*"
                className="mt-2 block w-full text-sm font-normal text-slate-600 file:mr-3 file:min-h-10 file:cursor-pointer file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:text-sm file:font-medium file:text-slate-800"
              />
            </label>

            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className={QUIET}>Cancelar</button>
              <button type="submit" disabled={pending} className={PRIMARY}>{pending ? 'Creando…' : 'Crear estudio'}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
