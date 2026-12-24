'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

const REASONS = ['차량 고장', '건강 문제', '가족 사정', '다른 운행과 시간 충돌'];

/** 확정 운행의 배송 1건을 다른 기사에게 넘기는 요청. 넘겨받기 전까지는 본인이 책임 */
export function ReplacementRequest({ stopId, code }: { stopId: string; code: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(REASONS[0]!);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button type="button" className="text-xs text-rose-700 underline" onClick={() => setOpen(true)} data-testid={`replace-open-${code}`}>
        대체 요청
      </button>
    );
  return (
    <div className="mt-1 w-full space-y-1 rounded-md bg-rose-50 p-2 text-xs" data-testid="replace-form">
      <p className="text-rose-800">다른 기사가 넘겨받아야만 빠질 수 있습니다. 넘겨받기 전까지는 본인이 배송해야 하며, 고객 날짜·시간은 바뀌지 않습니다.</p>
      <label className="sr-only" htmlFor={`reason-${stopId}`}>
        사유
      </label>
      <select id={`reason-${stopId}`} className="input py-1" value={reason} onChange={(e) => setReason(e.target.value)}>
        {REASONS.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      {err && (
        <p role="alert" className="text-rose-700">
          {err}
        </p>
      )}
      <div className="flex gap-1">
        <button type="button" className="btn-secondary btn-sm flex-1" onClick={() => setOpen(false)}>
          닫기
        </button>
        <button
          type="button"
          className="btn-danger btn-sm flex-1"
          disabled={busy}
          data-testid="replace-submit"
          onClick={async () => {
            setBusy(true);
            const r = await api('/api/driver/replacements', { body: { stopId, reason } });
            setBusy(false);
            if (!r.ok) return setErr(errorText(r));
            setOpen(false);
            router.refresh();
          }}
        >
          대체 요청 올리기
        </button>
      </div>
    </div>
  );
}
