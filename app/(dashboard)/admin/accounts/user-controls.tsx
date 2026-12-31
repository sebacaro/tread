'use client';

import { useState } from 'react';
import { Modal } from '@/components/research/modal';
import { DANGER, FOCUS_RING, QUIET, QUIET_DANGER, SECONDARY } from '@/components/research/ui';
import { ROLE_LABELS, ROLES, type Role } from '@/lib/roles';
import { updateAdminAction } from './actions';

/** Native select with our own chevron: the browser's one sits glued to the border. */
export function RoleSelect({ className = '', ...props }: React.ComponentProps<'select'>) {
  return (
    <span className={`relative block ${className}`}>
      <select {...props} className={`block min-h-11 w-full appearance-none rounded-lg border border-slate-300 bg-white py-2 pr-9 pl-3 text-base text-slate-900 hover:border-slate-400 sm:min-h-10 sm:text-sm ${FOCUS_RING}`}>
        {ROLES.map((value) => <option key={value} value={value}>{ROLE_LABELS[value]}</option>)}
      </select>
      <svg aria-hidden viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.75"
        className="pointer-events-none absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 text-slate-500">
        <path d="m4 6 4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** The role is only saved on purpose: the button shows up once the choice differs. */
export function RoleForm({ id, email, role }: { id: string; email: string; role: Role }) {
  const [choice, setChoice] = useState<Role>(role);
  return (
    <form action={updateAdminAction} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <RoleSelect name="operation" value={choice} onChange={(event) => setChoice(event.target.value as Role)}
        aria-label={`Rol de ${email}`} className="w-full sm:w-36 sm:shrink-0" />
      {choice !== role && <button aria-label={`Guardar rol: ${email}`} className={`${SECONDARY} shrink-0 whitespace-nowrap`}>Guardar</button>}
    </form>
  );
}

export function RemoveAccess({ id, email }: { id: string; email: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={`Quitar acceso: ${email}`} className={QUIET_DANGER}>
        Quitar acceso
      </button>
      {open && (
        <Modal title="Quitar acceso" onClose={() => setOpen(false)}>
          <p className="text-left text-sm break-words whitespace-normal text-slate-700">
            <strong>{email}</strong> ya no podrá entrar y sus credenciales de integración quedarán revocadas.
            Sus estudios se conservan. Para habilitar la cuenta otra vez, agrega el mismo correo.
          </p>
          <form action={updateAdminAction} onSubmit={() => setOpen(false)} className="mt-6 flex justify-end gap-2">
            <input type="hidden" name="id" value={id} />
            <button type="button" onClick={() => setOpen(false)} className={QUIET}>Cancelar</button>
            <button name="operation" value="remove" className={DANGER}>Quitar acceso</button>
          </form>
        </Modal>
      )}
    </>
  );
}
