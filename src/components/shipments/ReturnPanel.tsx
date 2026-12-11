'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

type Pickup = { id: string; pickupDate: string; windowStart: string; windowEnd: string; status: string } | null;
type Slot = { id: string; date: string; windowStart: string; windowEnd: string; status: string; remainingUnits: number; fits: boolean };

const RETURNABLE = ['DELIVERY_FAILED', 'DELIVERED', 'INSPECTED_DAMAGED', 'STORED', 'BOOKING_AVAILABLE', 'CLAIM_RESOLVED'];

/**
 * 반품 처리 패널 (판매사/운영자 공용).
 * 요청 → (배송된 물품이면) 회수 일정 선택(실제 capacity) → 회수 완료 → 판매사 인계 완료
 */
export function ReturnPanel({ shipmentId, status, pickupNeeded, pickup, ops }: { shipmentId: string; status: string; pickupNeeded: boolean; pickup: Pickup; ops: boolean }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [blockers, setBlockers] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const call = async (path: string, body: unknown, done = '처리되었습니다.') => {
    setBusy(true);
    const r = await api(path, { body });
    setBusy(false);
    setMsg(r.ok ? done : errorText(r));
    if (r.ok) {
      setSlots(null);
      router.refresh();
    }
  };
  const loadSlots = async () => {
    const r = await api<{ slots: Slot[]; blockers: string[] }>(`/api/returns/${shipmentId}/slots`);
    if (!r.ok) return setMsg(errorText(r));
    setSlots(r.data.slots.filter((x) => x.fits));
    setBlockers(r.data.blockers);
  };
  const inReturn = ['RETURN_REQUESTED', 'RETURNING', 'RETURNED'].includes(status);
  if (!inReturn && !RETURNABLE.includes(status)) return null;
  return (
    <section className="card space-y-2" data-testid="return-panel">
      <h3 className="font-semibold">반품 / 회수</h3>
      {!inReturn && (
        <div className="flex flex-wrap gap-2">
          <input aria-label="반품 사유" className="input min-w-0 flex-1 py-1" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="반품 사유 (필수)" />
          <button className="btn-secondary btn-sm" disabled={busy || reason.trim().length < 2} onClick={() => call(`/api/returns/${shipmentId}`, { action: 'request', reason }, '반품 요청이 접수되었습니다.')} data-testid="return-request">
            반품 요청
          </button>
        </div>
      )}
      {status === 'RETURN_REQUESTED' && (
        <p className="text-sm text-slate-600">{pickupNeeded ? '고객에게 배송된 물품입니다. 방문 회수 일정이 필요합니다.' : '거점 보관 중인 물품입니다. 방문 없이 판매사로 반출합니다.'}</p>
      )}
      {pickup && (
        <p className="text-sm" data-testid="return-pickup">
          회수 일정: <b>{pickup.pickupDate} {pickup.windowStart}~{pickup.windowEnd}</b> · {pickup.status}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {status === 'RETURN_REQUESTED' && pickupNeeded && !pickup && (
          <button className="btn-secondary btn-sm" onClick={loadSlots} data-testid="return-load-slots">
            회수 가능 시간대 보기
          </button>
        )}
        {pickup?.status === 'SCHEDULED' && (
          <button className="btn-danger btn-sm" disabled={busy} onClick={() => window.confirm('회수 일정을 취소할까요?') && call(`/api/returns/pickups/${pickup.id}`, { action: 'cancel' }, '회수 일정이 취소되었습니다.')}>
            회수 일정 취소
          </button>
        )}
        {ops && pickup?.status === 'SCHEDULED' && (
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => call(`/api/returns/pickups/${pickup.id}`, { action: 'picked_up' })} data-testid="return-picked-up">
            현장 회수 완료
          </button>
        )}
        {ops && status === 'RETURN_REQUESTED' && !pickupNeeded && (
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => call(`/api/returns/${shipmentId}`, { action: 'start_hub' })}>
            거점 → 판매사 반출 시작
          </button>
        )}
        {ops && status === 'RETURNING' && (
          <button className="btn-primary btn-sm" disabled={busy} onClick={() => call(`/api/returns/${shipmentId}`, { action: 'complete' })} data-testid="return-complete">
            판매사 인계 완료
          </button>
        )}
      </div>
      {blockers.map((b) => (
        <p key={b} className="text-xs text-amber-700">
          {b}
        </p>
      ))}
      {slots && (
        <ul className="grid gap-1 sm:grid-cols-2" data-testid="return-slots">
          {slots.length === 0 && <li className="text-sm text-slate-500">가능한 시간대가 없습니다. 운영팀에 문의하세요.</li>}
          {slots.slice(0, 20).map((s) => (
            <li key={s.id}>
              <button className="btn-secondary btn-sm w-full justify-between" disabled={busy} onClick={() => call(`/api/returns/${shipmentId}`, { action: 'schedule', slotId: s.id }, '회수 일정이 확정되었습니다.')}>
                {s.date} {s.windowStart}~{s.windowEnd} <span className="text-xs text-slate-500">잔여 {s.remainingUnits}U</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {msg && (
        <p role="status" className="text-sm text-slate-700">
          {msg}
        </p>
      )}
    </section>
  );
}
