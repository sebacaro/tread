import { connection } from 'next/server';
import { redirect } from 'next/navigation';
import { auth, signOut } from '@/auth';
import { BrandMark } from '@/components/brand-mark';
import { SidebarLink } from '@/components/sidebar-link';

// Every page in this group reads the session cookie and live DB data per admin —
// nothing here is safe to prerender statically.
export const instant = false;

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const session = await auth();
  if (!session?.user) redirect('/login');

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 md:flex-row">
      <aside className="relative flex w-full shrink-0 flex-col bg-zinc-950 text-zinc-300 md:w-60 print:hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 hidden w-px md:block bg-gradient-to-b from-transparent via-blue-500/40 to-transparent"
        />
        <div className="flex items-center gap-2.5 px-5 pt-4 pb-2 md:py-5">
          <BrandMark size={28} />
          <span className="text-[15px] font-semibold tracking-tight text-white">Tread</span>
        </div>
        <nav aria-label="Principal" className="flex flex-wrap gap-1 px-3 py-2 text-sm md:block md:flex-1">
          <SidebarLink href="/" alsoActive="/projects">Inicio</SidebarLink>
          <SidebarLink href="/research">Investigación</SidebarLink>
          {session.user.role === 'owner' && <SidebarLink href="/admin/accounts">Usuarios</SidebarLink>}
          {session.user.role === 'owner' && <SidebarLink href="/admin/security">Seguridad</SidebarLink>}
        </nav>
        <form
          action={async () => {
            'use server';
            await signOut({ redirectTo: '/login' });
          }}
          className="absolute top-3 right-4 text-right md:static md:border-t md:border-white/10 md:p-4 md:text-left"
        >
          <div className="mb-2 hidden truncate text-xs text-zinc-500 md:block">{session.user.email}</div>
          <button type="submit" className="rounded py-1 text-xs text-zinc-400 transition-colors hover:text-zinc-100 focus-visible:outline-2 focus-visible:outline-blue-400">
            Cerrar sesión
          </button>
        </form>
      </aside>
      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}
