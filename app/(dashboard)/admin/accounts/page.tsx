import { asc, eq } from 'drizzle-orm';
import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { auth } from '@/auth';
import { admins } from '@/db/schema';
import { db } from '@/lib/db';
import { Badge, FIELD, PAGE, PANEL, PRIMARY } from '@/components/research/ui';
import { isGuestEmail } from '@/lib/demo';
import { normalizeRole, ROLE_LABELS } from '@/lib/roles';
import { addAdminAction } from './actions';
import { RemoveAccess, RoleForm, RoleSelect } from './user-controls';

export const instant = false;

const errors: Record<string, string> = {
  invalid: 'Revisa el correo electrónico o los datos enviados.',
  duplicate: 'Ese correo electrónico ya tiene acceso.',
  self: 'No puedes quitar ni cambiar el rol de tu propia cuenta.',
  missing: 'La cuenta ya no está activa. Actualiza la página.',
  last_owner: 'Debe quedar al menos una persona con el rol de Propietario.',
};

export default async function UsersPage({ searchParams }: {
  searchParams: Promise<{ error?: string; success?: string }>;
}) {
  await connection();
  const session = await auth();
  if (!session?.user) redirect('/login');
  if (session.user.role !== 'owner') redirect('/');
  const params = await searchParams;
  const users = await db.select({ id: admins.id, email: admins.email, role: admins.role, createdAt: admins.createdAt })
    .from(admins).where(eq(admins.isActive, true)).orderBy(asc(admins.email));
  // Owners first, then by email.
  const sorted = [...users].sort((a, b) => Number(normalizeRole(b.role) === 'owner') - Number(normalizeRole(a.role) === 'owner'));

  return (
    <div className={`${PAGE} max-w-5xl space-y-6 py-8 text-slate-900`}>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Usuarios del equipo</h1>
        <p className="mt-1 text-sm text-slate-600">Administra quién puede acceder a los estudios y qué puede hacer.</p>
      </header>
      {params.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{Object.hasOwn(errors, params.error) ? errors[params.error] : 'No se pudo realizar el cambio.'}</p>}
      {params.success && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{params.success === 'added' ? 'Usuario habilitado.' : 'Usuario actualizado.'}</p>}
      <section aria-labelledby="add-user-heading" className={`${PANEL} p-4 sm:p-5`}>
        <h2 id="add-user-heading" className="font-semibold">Agregar usuario</h2>
        <form action={addAdminAction} className="mt-3 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_auto]">
          <label className="block min-w-0 text-sm font-medium text-slate-700">
            Correo de Google
            <input name="email" type="email" required maxLength={254} autoComplete="email" placeholder="name@example.com" className={`${FIELD} min-h-11 sm:min-h-10`} />
          </label>
          <label className="block text-sm font-medium text-slate-700">
            Rol
            <RoleSelect name="role" defaultValue="viewer" className="mt-1" />
          </label>
          <button className={`${PRIMARY} min-h-11 sm:min-h-10`}>Agregar usuario</button>
        </form>
        <dl className="mt-4 flex flex-col gap-1 text-xs text-slate-600 sm:flex-row sm:flex-wrap sm:gap-x-5">
          {[['Lector', 'consulta resultados y exporta datos.'], ['Editor', 'crea, edita, publica y elimina estudios.'], ['Propietario', 'edita todo y administra el acceso.']].map(([name, text]) => (
            <div key={name} className="flex gap-1"><dt className="font-semibold text-slate-800">{name}:</dt><dd>{text}</dd></div>
          ))}
        </dl>
      </section>
      <section aria-labelledby="users-heading" className={PANEL}>
        <div className="border-b border-slate-200 px-4 py-4 sm:px-5">
          <h2 id="users-heading" className="font-semibold">Usuarios con acceso <span className="ml-1 text-sm font-normal text-slate-500">({users.length})</span></h2>
        </div>
        <div className="overflow-x-auto rounded-b-xl">
          <table className="mobile-table w-full text-left text-sm">
            <caption className="sr-only">Cuentas con acceso a Tread</caption>
            <thead className="sr-only">
              <tr>{['Usuario', 'Rol', 'Acciones'].map((label) => <th key={label} scope="col">{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700">
              {sorted.map((user) => {
                const self = user.id === session.user.id;
                // The demo guest is always a viewer and the actions refuse to change it; the demo flags turn it off.
                const guest = isGuestEmail(user.email);
                const fixed = self || guest;
                return (
                  <tr key={user.id}>
                    <td data-label="Usuario" className="px-5 py-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span aria-hidden className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-sm font-semibold uppercase text-slate-600 sm:flex">{user.email.charAt(0)}</span>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 font-medium break-all text-slate-900">{user.email}{self && <Badge tone="info">Tú</Badge>}{guest && <Badge tone="neutral">Invitado de la demo</Badge>}</p>
                          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">Desde {user.createdAt.toLocaleDateString('es', { timeZone: 'UTC' })}</p>
                        </div>
                      </div>
                    </td>
                    <td data-label="Rol" className="px-5 py-3 md:w-72">
                      {fixed
                        ? <span className="px-3">{ROLE_LABELS[normalizeRole(user.role)]}</span>
                        : <RoleForm key={user.role} id={user.id} email={user.email} role={normalizeRole(user.role)} />}
                    </td>
                    <td data-label="Acciones" className="px-5 py-3 before:!hidden md:w-40">
                      <div className="flex justify-end">{!fixed && <RemoveAccess id={user.id} email={user.email} />}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
