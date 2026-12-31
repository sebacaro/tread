'use client';

import { useState, type ComponentProps } from 'react';
import { Modal } from './modal';
import { Runner } from './runner';
import { SECONDARY } from './ui';

export function Preview({ study }: { study: NonNullable<ComponentProps<typeof Runner>['preview']> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={SECONDARY}>Vista previa</button>
      {open && (
        <Modal title="Vista previa: no se registran respuestas" onClose={() => setOpen(false)} className="flex h-[90dvh] max-w-5xl flex-col">
          <button type="button" onClick={() => setOpen(false)} className={`${SECONDARY} mb-4 self-start`}>Cerrar vista previa</button>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto rounded-xl border border-slate-200">
            <Runner preview={study} />
          </div>
        </Modal>
      )}
    </>
  );
}
