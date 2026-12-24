'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

/** 운영자 대체 기사 배정: 같은 날짜 근무 기사 중 선택 (고객 날짜·시간 유지) */
export function ReplacementAssign({ id, candidates }: { id: string; candidates: Array<{ driverId: string; label: string }> }) {
  const router = useRouter();
  const [driverId, setDriverId] = useState(candidates[0]?.driverId ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!candidates.length) return <span className="text-xs text-rose-600">이 날짜에 다른 근무 기사가 없습니다 (근무 편성 필요)</span>;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <select className="input py-1 text-xs" value={driverId} onChange={(e) => setDriverId(e.target.value)} aria-label="대체 기사">
        {candidates.map((c) => (
          <option key={c.driverId} value={c.driverId}>
            {c.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="btn-primary btn-sm"
        disabled={busy || !driverId}
        data-testid={`replacement-assign-${id}`}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          const r = await api(`/api/admin/replacements/${id}/assign`, { body: { driverId } });
          setBusy(false);
          if (!r.ok) return setErr(errorText(r));
          router.refresh();
        }}
      >
        대체 배정
      </button>
      {err && (
        <span role="alert" className="w-full text-xs text-rose-600">
          {err}
        </span>
      )}
    </span>
  );
}
