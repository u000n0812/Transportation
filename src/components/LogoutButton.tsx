'use client';

import { useRouter } from 'next/navigation';
import { api } from './client-api';

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn-secondary btn-sm"
      onClick={async () => {
        await api('/api/auth/logout', { method: 'POST', body: {} });
        router.replace('/login');
        router.refresh();
      }}
    >
      로그아웃
    </button>
  );
}
