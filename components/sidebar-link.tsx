'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function SidebarLink({ href, alsoActive, children }: { href: string; alsoActive?: string; children: React.ReactNode }) {
  const path = usePathname();
  const active = path === href || (href !== '/' && path.startsWith(`${href}/`)) || Boolean(alsoActive && path.startsWith(alsoActive));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`block rounded-lg px-3 py-2 font-medium focus-visible:outline-2 focus-visible:outline-blue-400 md:mt-1 ${active ? 'bg-white/[0.06] text-white' : 'hover:bg-white/[0.06] hover:text-white'}`}
    >
      {children}
    </Link>
  );
}
