'use client';

import { useEffect, useId, useRef } from 'react';

/** Native modal dialog: focus trap, Escape and focus return come from the browser. */
export function Modal({ title, onClose, children, className = 'max-w-lg' }: {
  title: string; onClose: () => void; children: React.ReactNode; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] overscroll-contain rounded-2xl bg-white p-6 text-slate-900 shadow-xl backdrop:bg-zinc-950/50 ${className}`}>
      <h2 id={titleId} className="mb-4 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  );
}
