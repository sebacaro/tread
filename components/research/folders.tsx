'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Modal } from './modal';
import { api } from './shared';
import { DANGER, FIELD, PRIMARY, QUIET } from './ui';

type Folder = { id: string; name: string };

function NameDialog({ title, action, initial = '', onClose, onSave }: {
  title: string; action: string; initial?: string; onClose: () => void; onSave: (name: string) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal title={title} onClose={onClose}>
      <form className="space-y-5" onSubmit={async (event) => {
        event.preventDefault();
        setPending(true);
        setError('');
        try {
          await onSave(String(new FormData(event.currentTarget).get('name')));
        } catch (cause) {
          setError((cause as Error).message);
          setPending(false);
        }
      }}>
        <label className="block text-sm font-medium text-slate-800">
          Nombre de la carpeta
          <input name="name" required maxLength={200} defaultValue={initial} autoFocus autoComplete="off" className={FIELD} />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={QUIET}>Cancelar</button>
          <button type="submit" disabled={pending} className={PRIMARY}>{pending ? 'Guardando…' : action}</button>
        </div>
      </form>
    </Modal>
  );
}

export function NewFolder() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${QUIET} mt-2 justify-start px-3`}>+ Nueva carpeta</button>
      {open && (
        <NameDialog title="Nueva carpeta" action="Crear carpeta" onClose={() => setOpen(false)} onSave={async (name) => {
          const folder = await api<Folder>('/api/research/folders', 'POST', { name });
          setOpen(false);
          router.push(`/research?folder=${folder.id}`);
          router.refresh();
        }} />
      )}
    </>
  );
}

export function FolderActions({ folder, studies }: { folder: Folder; studies: number }) {
  const router = useRouter();
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const url = `/api/research/folders/${folder.id}`;
  return (
    <div className="flex flex-wrap gap-1">
      <button type="button" onClick={() => setDialog('rename')} className={QUIET}>Renombrar carpeta</button>
      <button type="button" onClick={() => { setError(''); setDialog('delete'); }} className={`${QUIET} text-rose-700`}>Eliminar carpeta</button>
      {dialog === 'rename' && (
        <NameDialog title="Renombrar carpeta" action="Guardar nombre" initial={folder.name} onClose={() => setDialog(null)} onSave={async (name) => {
          await api(url, 'PATCH', { name });
          setDialog(null);
          router.refresh();
        }} />
      )}
      {dialog === 'delete' && (
        <Modal title="Eliminar carpeta" onClose={() => setDialog(null)}>
          <p className="text-sm break-words text-slate-700">
            Vas a eliminar la carpeta <strong>{folder.name}</strong>.{' '}
            {studies === 0 ? 'Está vacía.' : `${studies === 1 ? 'Su estudio queda' : `Sus ${studies} estudios quedan`} sin carpeta. No se borra ningún estudio.`}
          </p>
          {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" onClick={() => setDialog(null)} className={QUIET}>Cancelar</button>
            <button type="button" className={DANGER} onClick={async () => {
              try {
                await api(url, 'DELETE');
                setDialog(null);
                router.push('/research');
                router.refresh();
              } catch (cause) {
                setError((cause as Error).message);
              }
            }}>Eliminar carpeta</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
