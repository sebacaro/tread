'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { BLOCK_LABELS, TEMPLATES, type StudyStatus, type TemplateId } from '@/lib/research/blocks';
import { Modal } from './modal';
import { api } from './shared';
import { DANGER, FIELD, LINK, PANEL, PRIMARY, QUIET, SECONDARY, StatusBadge } from './ui';

export type ListedStudy = {
  id: string; title: string; status: StudyStatus; participants: number; ownerEmail: string | null; updated: string; blockCount: number;
  folderId: string | null;
};

const describe = (id: TemplateId) => TEMPLATES[id].blocks.length
  ? TEMPLATES[id].blocks.map(([type]) => BLOCK_LABELS[type]).join(' → ')
  : 'Solo bienvenida y agradecimiento';

export function NewResearchStudy() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/research/studies', 'POST', {
        title: fields.get('title'), template: fields.get('template'),
      });
      // Cache Components keeps this page's state, so the dialog is reset before leaving.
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
      <button type="button" onClick={() => setOpen(true)} className={PRIMARY}>Nuevo estudio</button>
      {open && (
        <Modal title="Nuevo estudio" onClose={() => setOpen(false)}>
          <form onSubmit={onSubmit} className="space-y-5">
            <label className="block text-sm font-medium text-slate-800">
              Nombre del estudio
              <input name="title" required maxLength={500} autoFocus autoComplete="off" placeholder="Ej.: Pedido en la tienda…" className={FIELD} />
            </label>
            <fieldset className="space-y-2">
              <legend className="mb-2 text-sm font-medium text-slate-800">Punto de partida</legend>
              {(Object.keys(TEMPLATES) as TemplateId[]).map((id) => (
                <label key={id} className="flex cursor-pointer gap-3 rounded-lg border border-slate-300 p-3 has-checked:border-blue-600 has-checked:bg-blue-50 has-focus-visible:outline-2 has-focus-visible:outline-blue-600">
                  <input type="radio" name="template" value={id} defaultChecked={id === 'blank'} className="mt-1 accent-blue-600" />
                  <span className="min-w-0 text-sm">
                    <span className="block font-medium text-slate-900">{TEMPLATES[id].name}</span>
                    <span className="block text-slate-600">{describe(id)}</span>
                  </span>
                </label>
              ))}
            </fieldset>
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

export function ResearchList({ studies, folders, editor }: { studies: ListedStudy[]; folders: { id: string; name: string }[]; editor: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<ListedStudy | null>(null);

  async function run(id: string, action: () => Promise<unknown>) {
    setBusy(id);
    setError('');
    try {
      await action();
      router.refresh();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <p aria-live="polite" className="text-sm text-rose-700">{error}</p>
      <ul className={`${PANEL} divide-y divide-slate-200`}>
        {studies.map((study) => (
          <li key={study.id} className="flex flex-col gap-3 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:gap-6">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/research/${study.id}`} className="min-w-0 rounded font-semibold break-words text-slate-900 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
                  {study.title}
                </Link>
                <StatusBadge status={study.status} />
              </div>
              <p className="mt-1 text-sm break-words text-slate-600">
                {study.blockCount} {study.blockCount === 1 ? 'bloque' : 'bloques'} · Actualizado el {study.updated}
                {study.ownerEmail ? ` · ${study.ownerEmail}` : ''}
              </p>
            </div>
            <p className="text-sm text-slate-600 lg:w-28 lg:text-right">
              <span className="text-lg font-semibold text-slate-900 tabular-nums">{study.participants}</span>{' '}
              {study.participants === 1 ? 'participante' : 'participantes'}
            </p>
            <div className="flex flex-wrap items-center gap-1">
              {editor && folders.length > 0 && (
                <select aria-label={`Carpeta de ${study.title}`} value={study.folderId ?? ''} disabled={busy === study.id}
                  onChange={(event) => { const folderId = event.target.value || null; void run(study.id, () => api(`/api/research/studies/${study.id}/folder`, 'PUT', { folderId })); }}
                  className={`${SECONDARY} mr-1 max-w-44`}>
                  <option value="">Sin carpeta</option>
                  {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                </select>
              )}
              <Link href={`/research/${study.id}/results`} className={SECONDARY}>Resultados</Link>
              {editor && <><button type="button" disabled={busy === study.id} onClick={() => run(study.id, () => api(`/api/research/studies/${study.id}/duplicate`, 'POST'))} className={QUIET}>
                Duplicar
              </button>
              <button type="button" disabled={busy === study.id} onClick={() => setDeleting(study)} className={`${QUIET} text-rose-700`}>Eliminar</button></>}
            </div>
          </li>
        ))}
      </ul>

      {deleting && (
        <Modal title="Eliminar estudio" onClose={() => setDeleting(null)}>
          <p className="text-sm break-words text-slate-700">
            Vas a eliminar <strong>{deleting.title}</strong>
            {deleting.participants ? ` y las respuestas de ${deleting.participants} ${deleting.participants === 1 ? 'participante' : 'participantes'}` : ''}.
            No se puede deshacer.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleting(null)} className={QUIET}>Cancelar</button>
            <button type="button" className={DANGER} onClick={() => {
              const study = deleting;
              setDeleting(null);
              void run(study.id, () => api(`/api/research/studies/${study.id}`, 'DELETE'));
            }}>Eliminar estudio</button>
          </div>
        </Modal>
      )}
    </>
  );
}

export function ClearFilters() {
  return <Link href="/research" className={LINK}>Quitar filtros</Link>;
}
