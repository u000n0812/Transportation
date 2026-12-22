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

/**
 * 귀로 집하 요청: 판매사 출고지까지 배송 차량이 돌아오는 길에 들러 상품을 싣고 거점으로 입고.
 * 해당 지역에 그날 배송이 있어야 결합되며, 결합 여부는 배차 확정 후 확인된다.
 */
export function PickupRequestForm({ shipmentId, minDate }: { shipmentId: string; minDate: string }) {
  const [form, setForm] = useState({ pickupDate: minDate, windowStart: '13:00', windowEnd: '18:00', roadAddress: '', detailAddress: '' });
  const [msg, setMsg] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <section className="card space-y-2" data-testid="pickup-request">
      <h3 className="font-semibold">귀로 집하 요청 (출고지 → 거점)</h3>
      <p className="text-xs text-slate-500">그 지역에 배송하러 간 차량이 돌아오는 길에 들러 싣고 옵니다. 빈 차 복귀를 줄이는 대신 집하 시간대는 오후 위주로 넓게 잡아 주세요.</p>
      <div className="grid grid-cols-3 gap-2">
        <input aria-label="집하일" type="date" min={minDate} className="input" value={form.pickupDate} onChange={set('pickupDate')} />
        <input aria-label="집하 시작" type="time" className="input" value={form.windowStart} onChange={set('windowStart')} />
        <input aria-label="집하 종료" type="time" className="input" value={form.windowEnd} onChange={set('windowEnd')} />
      </div>
      <input aria-label="출고지 도로명 주소" placeholder="출고지 도로명 주소 (부산)" className="input" value={form.roadAddress} onChange={set('roadAddress')} />
      <input aria-label="출고지 상세 주소" placeholder="상세 주소 (동/호, 출고장 위치)" className="input" value={form.detailAddress} onChange={set('detailAddress')} />
      <button
        className="btn-primary btn-sm"
        disabled={!form.roadAddress}
        onClick={async () => {
          const r = await api<{ pickupDate: string; window: string; district: string }>(`/api/merchant/shipments/${shipmentId}/pickup`, { body: { ...form, detailAddress: form.detailAddress || null } });
          setMsg(r.ok ? `집하 요청 완료: ${r.data.pickupDate} ${r.data.window} · ${r.data.district}` : errorText(r));
        }}
      >
        집하 요청
      </button>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </section>
  );
}
