'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

/** 정산서 초안 생성/재계산 (전체 판매사 또는 특정 판매사) */
export function SettlementGenerateForm({ defaultPeriod, merchants }: { defaultPeriod: string; merchants: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [period, setPeriod] = useState(defaultPeriod);
  const [merchantId, setMerchantId] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="card flex flex-wrap items-end gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await api<{ generated?: number; skipped?: number; deliveredCount?: number }>('/api/admin/settlements', { body: { period, merchantId: merchantId || undefined } });
        setBusy(false);
        if (!r.ok) return setMsg(errorText(r));
        setMsg(r.data.generated !== undefined ? `초안 ${r.data.generated}건 생성/재계산 · 확정되어 건너뜀 ${r.data.skipped}건` : `초안 재계산 완료 (${r.data.deliveredCount}건)`);
        router.refresh();
      }}
    >
      <div>
        <label className="label" htmlFor="period">
          정산월
        </label>
        <input id="period" className="input" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} required />
      </div>
      <div className="min-w-0">
        <label className="label" htmlFor="merchant">
          판매사
        </label>
        <select id="merchant" className="input min-w-0" value={merchantId} onChange={(e) => setMerchantId(e.target.value)}>
          <option value="">전체 판매사</option>
          {merchants.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </div>
      <button className="btn-primary" disabled={busy} data-testid="settlement-generate">
        초안 생성 / 재계산
      </button>
      {msg && (
        <p role="status" className="w-full text-sm text-slate-600">
          {msg}
        </p>
      )}
    </form>
  );
}
