'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

export function ClaimResponseForm({ claimId }: { claimId: string }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api(`/api/merchant/claims/${claimId}/response`, { body: { response: text } });
        if (!r.ok) return setErr(errorText(r));
        router.refresh();
      }}
    >
      <input aria-label="클레임 답변" className="input min-w-40 flex-1 py-1" required minLength={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 교환품을 3일 안에 입고" />
      <button className="btn-secondary btn-sm">답변</button>
      {err && <span className="w-full text-xs text-rose-600">{err}</span>}
    </form>
  );
}
