'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

type Preview = { bookability: { bookable: boolean; earliestDate: string | null; reason: string }; booking: { code: string; date: string; window: string } | null; impact: { impacted: boolean; reason: string } };

/** ETA 변경 (영향 미리보기 → 저장) + 예약 링크 재발급. 판매사·운영자 공용 */
export function EtaAndLinkActions({ shipmentId, canEditEta, etaEndpoint, linkEndpoint, linkBody }: { shipmentId: string; canEditEta: boolean; etaEndpoint: string; linkEndpoint: string; linkBody?: unknown }) {
  const router = useRouter();
  const [eta, setEta] = useState('');
  const [confidence, setConfidence] = useState('HIGH');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const isAdmin = etaEndpoint.startsWith('/api/admin');
  const body = (p: boolean) => (isAdmin ? { action: p ? 'eta_preview' : 'eta', eta, confidence } : { eta, confidence, preview: p });

  return (
    <section className="card space-y-3" data-shipment={shipmentId}>
      {canEditEta && (
        <div className="space-y-2">
          <h3 className="font-semibold">입고예정일(ETA) 변경</h3>
          <div className="flex flex-wrap gap-2">
            <input aria-label="새 입고예정일" type="date" className="input max-w-44" value={eta} onChange={(e) => setEta(e.target.value)} />
            <select aria-label="신뢰도" className="input max-w-32" value={confidence} onChange={(e) => setConfidence(e.target.value)}>
              <option>HIGH</option>
              <option>MEDIUM</option>
              <option>LOW</option>
            </select>
            <button
              className="btn-secondary btn-sm"
              disabled={!eta}
              onClick={async () => {
                const r = await api<Preview>(etaEndpoint, { body: body(true) });
                if (!r.ok) return setMsg(errorText(r));
                setPreview(r.data);
                setMsg(null);
              }}
            >
              예약 영향 분석
            </button>
            <button
              className="btn-primary btn-sm"
              disabled={!eta}
              onClick={async () => {
                const r = await api(etaEndpoint, { body: body(false) });
                setMsg(r.ok ? 'ETA 가 변경되었습니다.' : errorText(r));
                if (r.ok) router.refresh();
              }}
            >
              저장
            </button>
          </div>
          {preview && (
            <div className={`rounded-md p-2 text-sm ${preview.impact.impacted ? 'bg-rose-50 text-rose-800' : 'bg-slate-50'}`} data-testid="eta-preview">
              <p>
                변경 후 예약가능일: <b>{preview.bookability.earliestDate ?? '예약 불가'}</b> ({preview.bookability.reason})
              </p>
              <p>
                {preview.booking ? `기존 예약 ${preview.booking.code} (${preview.booking.date} ${preview.booking.window}) → ` : ''}
                {preview.impact.impacted ? '영향 있음: ' : '영향 없음: '}
                {preview.impact.reason}
              </p>
            </div>
          )}
        </div>
      )}
      <div className="space-y-1">
        <h3 className="font-semibold">고객 예약 링크</h3>
        <button
          className="btn-secondary btn-sm"
          onClick={async () => {
            const r = await api<{ bookingUrl: string }>(linkEndpoint, { body: linkBody ?? {} });
            if (!r.ok) return setMsg(errorText(r));
            setLink(r.data.bookingUrl);
          }}
        >
          링크 재발급 (기존 링크 무효화)
        </button>
        {link && (
          <p className="break-all text-sm">
            <a href={link} className="text-brand-700 underline">
              {link}
            </a>
          </p>
        )}
      </div>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </section>
  );
}
