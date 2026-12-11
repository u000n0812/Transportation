import Link from 'next/link';
import { LogoutButton } from './LogoutButton';
import { NavLink } from './ui';
import { ROLE_LABELS } from '@/server/auth/rbac';
import type { SessionUser } from '@/server/auth/session';

export function AppShell({ user, nav, children }: { user: SessionUser; nav: Array<[string, string]>; children: React.ReactNode }) {
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-2 px-3 py-2">
          <Link href="/" className="font-bold text-brand-700">
            BigSlot <span className="text-xs font-normal text-slate-400">부산 예약배송 MVP</span>
          </Link>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="hidden sm:inline">
              {user.displayName} · {ROLE_LABELS[user.role]}
            </span>
            <LogoutButton />
          </div>
        </div>
        <nav aria-label="주 메뉴" className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-2 pb-2">
          {nav.map(([href, label]) => (
            <NavLink key={href} href={href}>
              {label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-7xl px-3 py-4">{children}</main>
    </div>
  );
}
