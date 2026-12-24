'use client';

import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { api, errorText } from '../client-api';

type Zone = { code: string; name: string; districts: string[] };
type Req = {
  bookingId: string;
  code: string;
  zone: string;
  district: string | null;
  window: string;
  units: number;
  weightKg: number;
  workers: number;
  install: boolean;
  inventoryReady: boolean;
  eligible: boolean;
  reasons: string[];
  payKrw: number;
  pay: { grossKrw: number; feeKrw: number; feeRate: number; perHourKrw: number; floorApplied: boolean; belowFloor: boolean };
};
type Pickup = { id: string; zone: string; district: string; window: string; units: number };
type Preview = {
  feasible: boolean;
  missing: Array<{ bookingId: string; reasons: string[] }>;
  stops: Array<{ kind: string; bookingId: string | null; eta: string }>;
  totalKm: number;
  emptyKm: number;
  baselineEmptyKm: number;
  endAt: string | null;
  pickupsAdded: number;
  payKrw: number;
  feeKrw: number;
  grossKrw: number;
  pay: Array<{ bookingId: string; feeRate: number; perHourKrw: number; discounts: string[]; floorApplied: boolean; belowFloor: boolean }>;
  paymentDueAt?: string;
};

const krw = (n: number) => `${n.toLocaleString('ko-KR')}원`;

export function TripPlanner({ date, editable, zones, requests, pickups, workers }: { date: string; editable: boolean; zones: Zone[]; requests: Req[]; pickups: Pickup[]; workers: number }) {
  const router = useRouter();
  const withReq = zones.filter((z) => requests.some((r) => r.zone === z.code));
  const [zone, setZone] = useState(withReq[0]?.code ?? zones[0]?.code ?? '');
  const [direction, setDirection] = useState<'ONE_WAY' | 'ROUND_TRIP'>('ONE_WAY');
  const [picked, setPicked] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Preview | null>(null);

  const zoneReqs = useMemo(() => requests.filter((r) => r.zone === zone), [requests, zone]);
  const zonePickups = pickups.filter((p) => p.zone === zone);
  const body = { date, zone, direction, bookingIds: picked };

  function toggle(id: string) {
    setPreview(null);
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  }

  async function run(kind: 'preview' | 'confirm') {
    setBusy(true);
    setErr(null);
    const r = await api<Preview>(`/api/driver/trips/${kind}`, { body });
    setBusy(false);
    if (!r.ok) {
      const d = r.error.details as { missing?: Array<{ reasons: string[] }> } | undefined;
      return setErr(d?.missing?.length ? `${r.error.message} — ${d.missing.flatMap((m) => m.reasons).join(', ')}` : errorText(r));
    }
    if (kind === 'preview') setPreview(r.data);
    else {
      setDone(r.data);
      setPicked([]);
      setPreview(null);
      router.refresh();
    }
  }

  return (
    <section className="card space-y-3" data-testid="trip-planner">
      <h2 className="font-semibold">{date} 운행 계획</h2>
      <fieldset>
        <legend className="label">가려는 권역 (B 지역)</legend>
        <div className="flex flex-wrap gap-1">
          {zones.map((z) => {
            const n = requests.filter((r) => r.zone === z.code).length;
            return (
              <button
                key={z.code}
                type="button"
                className={`btn-sm ${z.code === zone ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={z.code === zone}
                onClick={() => (setZone(z.code), setPicked([]), setPreview(null))}
                data-testid={`zone-${z.code}`}
              >
                {z.name} ({n})
              </button>
            );
          })}
        </div>
        <p className="mt-1 text-xs text-slate-500">{zones.find((z) => z.code === zone)?.districts.join(' · ')}</p>
      </fieldset>

      <fieldset>
        <legend className="label">운행 방식</legend>
        <div className="grid grid-cols-2 gap-2 text-sm">
          <label className={`rounded-lg border p-2 ${direction === 'ONE_WAY' ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`}>
            <input type="radio" name="direction" value="ONE_WAY" checked={direction === 'ONE_WAY'} onChange={() => (setDirection('ONE_WAY'), setPreview(null))} className="mr-1" />
            <b>가기만 (편도)</b>
            <span className="block text-xs text-slate-500">배송 후 바로 복귀/다음 일정</span>
          </label>
          <label className={`rounded-lg border p-2 ${direction === 'ROUND_TRIP' ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`} data-testid="dir-round">
            <input type="radio" name="direction" value="ROUND_TRIP" checked={direction === 'ROUND_TRIP'} onChange={() => (setDirection('ROUND_TRIP'), setPreview(null))} className="mr-1" />
            <b>돌아오는 길까지 (왕복)</b>
            <span className="block text-xs text-slate-500">귀로 집하 {zonePickups.length}건 함께 실어 옴</span>
          </label>
        </div>
      </fieldset>

      <div>
        <p className="label">배송 요청 — 고객이 이 날짜를 직접 선택함 (개인정보 비공개)</p>
        {zoneReqs.length === 0 && <p className="text-sm text-slate-500">이 권역의 확정 대기 요청이 없습니다.</p>}
        <ul className="space-y-2">
          {zoneReqs.map((r) => (
            <li key={r.bookingId} className={`rounded-lg border p-2 text-sm ${r.eligible ? 'border-slate-200' : 'border-slate-100 bg-slate-50 text-slate-400'}`} data-testid="trip-request">
              <label className="flex items-start gap-2">
                <input type="checkbox" disabled={!r.eligible || !editable} checked={picked.includes(r.bookingId)} onChange={() => toggle(r.bookingId)} className="mt-1" aria-label={`${r.code} 선택`} />
                <span className="flex-1">
                  <span className="flex flex-wrap justify-between gap-1">
                    <b>
                      {r.district ?? '-'} · {r.window}
                    </b>
                    <span>{krw(r.payKrw)}</span>
                  </span>
                  <span className="block text-xs">
                    {r.units} units · {r.weightKg}kg · {r.workers}인 작업{r.install ? ' · 설치' : ''} · {r.inventoryReady ? '거점 재고 확인됨' : '입고 전'}
                    {r.workers > workers ? ' · 내 팀 인원 부족' : ''}
                  </span>
                  <span className="block text-xs text-slate-500" data-testid="pay-breakdown">
                    결제 {krw(r.pay.grossKrw)} − 수수료 {krw(r.pay.feeKrw)} ({Math.round(r.pay.feeRate * 1000) / 10}%) = 기사 {krw(r.payKrw)} · 시간당 약 {krw(r.pay.perHourKrw)}
                    {r.pay.floorApplied && ' · 최저 보상 적용'}
                    {r.pay.belowFloor && <b className="text-rose-600"> · 단가 미달(운영 검토)</b>}
                  </span>
                  {!r.eligible && r.reasons.length > 0 && <span className="block text-xs text-rose-600">{r.reasons.join(', ')}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </div>

      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      {preview && (
        <div className="rounded-lg bg-slate-50 p-2 text-sm" data-testid="trip-preview" role="status">
          <p>
            {preview.stops.length}곳 · 총 {preview.totalKm.toFixed(1)}km · 공차 {preview.emptyKm.toFixed(1)}km
            {direction === 'ROUND_TRIP' && ` (빈 차 복귀 기준 ${preview.baselineEmptyKm.toFixed(1)}km)`} · 종료 예상 {preview.endAt ?? '-'}
          </p>
          <p>
            귀로 집하 {preview.pickupsAdded}건 · 예상 수입 <b>{krw(preview.payKrw)}</b> (결제 {krw(preview.grossKrw)} − 수수료 {krw(preview.feeKrw)}, 결제 완료분만 지급)
          </p>
          {[...new Set(preview.pay.flatMap((p) => p.discounts))].length > 0 && <p className="text-xs text-emerald-700">수수료 할인: {[...new Set(preview.pay.flatMap((p) => p.discounts))].join(', ')}</p>}
          <p className="text-xs text-slate-500">확정하면 이 보상액이 고정됩니다 (이후 수수료 정책이 바뀌어도 유지).</p>
        </div>
      )}
      {done && (
        <p className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800" data-testid="trip-confirmed" role="status">
          운행이 확정되었습니다. 고객에게 결제 안내가 발송되었고, 결제 기한은 확정 후 24시간입니다. 미결제 건은 자동으로 운행에서 빠집니다.
        </p>
      )}
      {!editable && <p className="text-xs text-amber-700">운행은 출발 전날까지 확정할 수 있습니다.</p>}
      <div className="flex gap-2">
        <button className="btn-secondary flex-1" disabled={busy || picked.length === 0 || !editable} onClick={() => run('preview')} data-testid="trip-preview-btn">
          경로 미리보기
        </button>
        <button className="btn-primary flex-1" disabled={busy || picked.length === 0 || !editable} onClick={() => run('confirm')} data-testid="trip-confirm-btn">
          운행 확정 ({picked.length})
        </button>
      </div>
      <p className="text-xs text-slate-500">확정하면 차량·인원·거점 재고가 고객 예약에 묶이고, 고객은 바뀌지 않는 날짜로 결제합니다. 확정 후 기사 사정으로 빠지면 운영팀이 대체 기사를 배정합니다.</p>
    </section>
  );
}
