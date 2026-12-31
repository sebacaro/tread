'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Modal } from '@/components/research/modal';
import { Badge, DANGER, EmptyState, PANEL, QUIET, QUIET_DANGER, SECONDARY } from '@/components/research/ui';

type Study = {
  id: string;
  name: string;
  slug: string;
  status: 'draft' | 'active' | 'stopped';
  studyType: 'task' | 'first_click';
  integration: string | null;
  participantCount: number;
  ownerEmail: string | null;
};

const STATUS = {
  draft: ['neutral', 'Borrador'],
  active: ['success', 'Activo'],
  stopped: ['danger', 'Detenido'],
} as const;

const STUDY_TYPE: Record<Study['studyType'], string> = { task: 'Prueba con tareas', first_click: 'Prueba de primer clic' };

export function StudiesTable({ studies, editor }: { studies: Study[]; editor: boolean }) {
  const router = useRouter();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [deleting, setDeleting] = useState<Study | null>(null);

  async function setStatus(id: string, status: Study['status']) {
    setBusyId(id);
    await fetch(`/api/projects/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    setBusyId(null);
    router.refresh();
  }

  async function copySnippet(id: string) {
    const res = await fetch(`/api/projects/${id}/share`);
    const data = await res.json();
    await navigator.clipboard.writeText(data.snippet);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  }

  async function deleteStudy(id: string) {
    setDeleting(null);
    setError('');
    setNotice('');
    setDeletingId(id);
    setBusyId(id);
    const res = await fetch(`/api/projects/${id}`, { method: 'DELETE' }).catch(() => null);
    setBusyId(null);
    setDeletingId(null);
    if (res?.ok) setNotice('Estudio eliminado.');
    if (!res?.ok) setError('No se pudo eliminar el estudio. Inténtalo de nuevo en unos minutos.');
    router.refresh();
  }

  if (studies.length === 0) {
    return (
      <>
        <p role="status" className="mb-2 text-sm text-slate-700 empty:hidden">{notice}</p>
        <EmptyState title="Todavía no hay estudios">
          <p>{editor ? 'Usa “Nuevo estudio” para crear el primero.' : 'Cuando el equipo cree uno, lo verás aquí.'}</p>
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <p role="status" className="mb-2 text-sm text-slate-700 empty:hidden">{notice}</p>
      <p aria-live="polite" className="mb-2 text-sm text-rose-700 empty:hidden">{error}</p>
      <ul aria-label="Tus estudios" className={`${PANEL} divide-y divide-slate-200`}>
        {studies.map((s) => (
          <li key={s.id} className="flex flex-col gap-3 px-4 py-4 sm:px-5 lg:flex-row lg:items-center lg:gap-6">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/projects/${s.id}`} className="min-w-0 rounded font-semibold break-words text-slate-900 hover:text-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600">
                  {s.name}
                </Link>
                <Badge tone={STATUS[s.status][0]}>{STATUS[s.status][1]}</Badge>
              </div>
              <p className="mt-1 text-sm break-words text-slate-600">
                {STUDY_TYPE[s.studyType]} · <span className="capitalize">{s.integration ?? 'vercel'}</span>
                {s.ownerEmail ? ` · ${s.ownerEmail}` : ''}
              </p>
            </div>
            <p className="text-sm text-slate-600 lg:w-32 lg:text-right">
              <span className="text-lg font-semibold text-slate-900 tabular-nums">{s.participantCount}</span>{' '}
              {s.participantCount === 1 ? 'participante' : 'participantes'}
            </p>
            {editor && (
              <div className="flex flex-wrap items-center gap-1 lg:w-80 lg:justify-end">
                <button type="button" onClick={() => copySnippet(s.id)} className={`${SECONDARY} mr-1`}>
                  {copiedId === s.id ? 'Copiado ✓' : 'Copiar código'}
                </button>
                {s.status !== 'active' && (
                  <button type="button" disabled={busyId === s.id} onClick={() => setStatus(s.id, 'active')} className={QUIET}>Activar</button>
                )}
                {s.status !== 'stopped' && (
                  <button type="button" disabled={busyId === s.id} onClick={() => setStatus(s.id, 'stopped')} className={QUIET}>Detener</button>
                )}
                <button type="button" disabled={busyId === s.id} onClick={() => setDeleting(s)} className={QUIET_DANGER}>
                  {deletingId === s.id ? <><span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" /> <span role="status">Eliminando…</span></> : 'Eliminar'}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      {deleting && (
        <Modal title="Eliminar estudio" onClose={() => setDeleting(null)}>
          <p className="text-sm break-words text-slate-700">
            Vas a eliminar <strong>{deleting.name}</strong>
            {deleting.participantCount > 0 ? ` y sus ${deleting.participantCount} sesiones registradas` : ''}. No se puede deshacer.
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setDeleting(null)} className={QUIET}>Cancelar</button>
            <button type="button" onClick={() => deleteStudy(deleting.id)} className={DANGER}>Eliminar estudio</button>
          </div>
        </Modal>
      )}
    </>
  );
}
