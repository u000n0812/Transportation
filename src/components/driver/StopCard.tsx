'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText, uploadPhoto } from '../client-api';
import { TicketForm } from '../SupportThread';

export type StopView = {
  id: string;
  sequence: number;
  status: string;
  /** DELIVERY | PICKUP(귀로 집하) */
  kind: string;
  shipmentId: string;
  shipmentCode: string;
  shipmentStatus: string;
  customerName: string;
  phone: string | null;
  address: string;
  entranceInfo: string | null;
  items: string[];
  requiredWorkers: number;
  siteText: string;
  window: string;
  plannedArrival: string;
  failReason: string | null;
  extraCharges: Array<{ id: string; label: string; quantity: number; amountKrw: number; status: string }>;
};
export type ExtraOption = { code: string; label: string; amountKrw: number; unitLabel: string | null };
const EXTRA_STATUS: Record<string, string> = { PROPOSED: '고객 승인 대기', APPROVED: '승인·결제 완료', REJECTED: '거절 (청구 안 함)' };

const FAIL_REASONS: Array<[string, string]> = [
  ['CUSTOMER_ABSENT', '고객 부재'],
  ['ACCESS_PROBLEM', '출입/엘리베이터 문제'],
  ['ITEM_DAMAGED', '상품 파손'],
  ['VEHICLE_ACCESS', '차량 진입 불가'],
  ['INSTALLATION_IMPOSSIBLE', '설치 불가'],
  ['CUSTOMER_REFUSED', '고객 수령 거부'],
  ['OTHER', '기타'],
];
const EXCEPTIONS: Array<[string, string]> = [
  ['ELEVATOR_OUT_OF_ORDER', '엘리베이터 고장'],
  ['EXTRA_STAIRS_WORK', '추가 계단 작업'],
  ['PARKING_UNAVAILABLE', '주차 불가'],
  ['VEHICLE_ACCESS_BLOCKED', '차량 진입 불가'],
  ['DELIVERY_DELAY', '배송 지연'],
  ['PARTIAL_DAMAGE', '일부 파손'],
  ['OTHER', '기타'],
];
const STOP_LABEL: Record<string, string> = { PENDING: '대기', ARRIVED: '도착', INSTALLING: '설치 중', COMPLETED: '완료', FAILED: '실패' };

export function StopCard({ stop, routeStarted, requiresInstall, extraOptions }: { stop: StopView; routeStarted: boolean; requiresInstall: boolean; extraOptions: ExtraOption[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<'none' | 'complete' | 'fail' | 'exception' | 'extra' | 'help'>('none');
  const [receiver, setReceiver] = useState(stop.customerName);
  const [confirmed, setConfirmed] = useState(false);
  const [itemsOk, setItemsOk] = useState(false);
  const [exCode, setExCode] = useState(extraOptions[0]?.code ?? '');
  const [exQty, setExQty] = useState(1);
  const [install, setInstall] = useState(requiresInstall);
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [mockPhoto, setMockPhoto] = useState(false);
  const [reason, setReason] = useState('CUSTOMER_ABSENT');
  const [exType, setExType] = useState('ELEVATOR_OUT_OF_ORDER');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function call(path: string, body: unknown = {}) {
    setBusy(true);
    setErr(null);
    const r = await api(path, { body });
    setBusy(false);
    if (!r.ok) {
      setErr(errorText(r));
      return false;
    }
    setMode('none');
    router.refresh();
    return true;
  }

  const done = stop.status === 'COMPLETED' || stop.status === 'FAILED';
  const pickup = stop.kind === 'PICKUP';
  return (
    <li className={`card ${done ? 'opacity-70' : ''}`} data-testid={`stop-${stop.shipmentCode}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs text-slate-500">
            #{stop.sequence} · {stop.window} · 예상 {stop.plannedArrival}
          </div>
          {pickup && (
            <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800" data-testid="pickup-badge">
              귀로 집하 · 싣고 거점 복귀
            </span>
          )}
          <div className="font-semibold">{stop.address}</div>
          <div className="text-sm">
            {stop.customerName}{' '}
            {stop.phone && (
              <a className="text-brand-700 underline" href={`tel:${stop.phone}`}>
                전화
              </a>
            )}
          </div>
        </div>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold" data-testid="stop-status">
          {STOP_LABEL[stop.status] ?? stop.status}
        </span>
      </div>
      <ul className="mt-2 text-sm">
        {stop.items.map((i) => (
          <li key={i}>· {i}</li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-slate-500">
        {stop.shipmentCode} · 인원 {stop.requiredWorkers}명 · {stop.siteText}
        {stop.entranceInfo ? ` · 공동현관: ${stop.entranceInfo}` : ''}
      </p>
      {stop.failReason && <p className="text-xs text-rose-600">실패 사유: {stop.failReason}</p>}

      {!done && routeStarted && (
        <div className="mt-3 flex flex-wrap gap-2">
          {stop.status === 'PENDING' && (
            <button className="btn-primary btn-sm" disabled={busy} onClick={() => call(`/api/driver/stops/${stop.id}/arrive`)} data-testid="stop-arrive">
              도착
            </button>
          )}
          {stop.status === 'ARRIVED' && requiresInstall && !pickup && (
            <button className="btn-secondary btn-sm" disabled={busy} onClick={() => call(`/api/driver/stops/${stop.id}/install`)}>
              설치 시작
            </button>
          )}
          {(stop.status === 'ARRIVED' || stop.status === 'INSTALLING') && (
            <button className="btn-primary btn-sm" onClick={() => setMode('complete')} data-testid="stop-complete-open">
              완료 처리
            </button>
          )}
          {(pickup || stop.shipmentStatus !== 'ALLOCATED') && (
            <button className="btn-danger btn-sm" onClick={() => setMode('fail')}>
              {pickup ? '집하 실패' : '배송 실패'}
            </button>
          )}
          {!pickup && (stop.status === 'ARRIVED' || stop.status === 'INSTALLING') && extraOptions.length > 0 && (
            <button className="btn-secondary btn-sm" onClick={() => setMode('extra')} data-testid="extra-open">
              추가 작업 제안
            </button>
          )}
          <button className="btn-secondary btn-sm" onClick={() => setMode('exception')}>
            현장 이슈 보고
          </button>
          <button className="btn-secondary btn-sm" onClick={() => setMode('help')} data-testid="help-open">
            운영팀에 도움 요청
          </button>
        </div>
      )}
      {!done && !routeStarted && <p className="mt-2 text-xs text-slate-400">배송 시작 후 처리할 수 있습니다.</p>}

      {stop.extraCharges.map((x) => (
        <p key={x.id} className="mt-1 text-xs text-slate-600">
          추가 작업 {x.label} ×{x.quantity} · {x.amountKrw.toLocaleString('ko-KR')}원 · <b>{EXTRA_STATUS[x.status] ?? x.status}</b>
        </p>
      ))}
      {mode === 'help' && <TicketForm shipmentId={stop.shipmentId} categories={['FIELD_HELP']} />}
      {mode === 'extra' && (
        <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
          <p className="text-xs text-slate-600">견적에 없던 작업만 제안하세요. 고객이 예약 링크에서 승인해야 결제되고, 승인된 금액은 전액 기사에게 지급됩니다. 현금으로 받지 않습니다.</p>
          <select aria-label="추가 작업 항목" className="input" value={exCode} onChange={(e) => setExCode(e.target.value)}>
            {extraOptions.map((o) => (
              <option key={o.code} value={o.code}>
                {o.label} ({o.amountKrw.toLocaleString('ko-KR')}원/{o.unitLabel ?? '건'})
              </option>
            ))}
          </select>
          <input aria-label="수량" className="input" type="number" min={1} max={20} value={exQty} onChange={(e) => setExQty(Number(e.target.value))} />
          <input aria-label="추가 작업 사유" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="사유 (고객에게 보입니다)" />
          <button className="btn-primary w-full" disabled={busy || note.trim().length < 2} data-testid="extra-submit" onClick={() => call(`/api/driver/stops/${stop.id}/extra-charge`, { ruleCode: exCode, quantity: exQty, reason: note })}>
            고객에게 승인 요청
          </button>
        </div>
      )}
      {mode === 'complete' && (
        <div className="mt-3 space-y-2 rounded-lg bg-slate-50 p-3">
          <label className="label" htmlFor={`recv-${stop.id}`}>
            {pickup ? '인계자 (출고 담당)' : '수령인'}
          </label>
          <input id={`recv-${stop.id}`} className="input" value={receiver} onChange={(e) => setReceiver(e.target.value)} />
          <div>
            <label className="label" htmlFor={`photo-${stop.id}`}>
              {pickup ? '집하(상차) 사진' : '배송 완료 사진'} (1장 이상 필수)
            </label>
            <input
              id={`photo-${stop.id}`}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              capture="environment"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const j = await uploadPhoto(file, 'DELIVERY', stop.shipmentId);
                if (j.ok) setPhotoId(j.data.id);
                else setErr(errorText(j));
              }}
            />
            {photoId && <p className="text-xs text-emerald-700">사진 업로드 완료</p>}
            <label className="mt-1 flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={mockPhoto} onChange={(e) => setMockPhoto(e.target.checked)} data-testid="mock-photo" /> 개발용 mock 사진 사용
            </label>
          </div>
          {requiresInstall && !pickup && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={install} onChange={(e) => setInstall(e.target.checked)} /> 설치 완료
            </label>
          )}
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} data-testid="receiver-confirm" /> {pickup ? '상품 인수 확인' : '고객 수령 확인'}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={itemsOk} onChange={(e) => setItemsOk(e.target.checked)} data-testid="items-confirm" /> 상품명·수량을 함께 확인함 ({stop.items.join(', ')})
          </label>
          <button
            className="btn-primary w-full"
            disabled={busy || !confirmed || !itemsOk || (!photoId && !mockPhoto)}
            data-testid="stop-complete-submit"
            onClick={() =>
              call(`/api/driver/stops/${stop.id}/complete`, {
                receiverName: receiver,
                receiverConfirmed: confirmed,
                itemsConfirmed: itemsOk,
                photoFileIds: photoId ? [photoId] : [],
                mockPhoto,
                installationCompleted: install && !pickup,
              })
            }
          >
            {pickup ? '집하 완료' : '배송 완료'}
          </button>
        </div>
      )}
      {mode === 'fail' && (
        <div className="mt-3 space-y-2 rounded-lg bg-rose-50 p-3">
          <select aria-label="실패 사유" className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
            {FAIL_REASONS.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <textarea aria-label="메모" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="메모" />
          <button className="btn-danger w-full" disabled={busy} onClick={() => call(`/api/driver/stops/${stop.id}/fail`, { reason, note: note || null })}>
            실패 처리
          </button>
        </div>
      )}
      {mode === 'exception' && (
        <div className="mt-3 space-y-2 rounded-lg bg-amber-50 p-3">
          <select aria-label="이슈 유형" className="input" value={exType} onChange={(e) => setExType(e.target.value)}>
            {EXCEPTIONS.map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
          <textarea aria-label="이슈 메모" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn-secondary w-full" disabled={busy} onClick={() => call(`/api/driver/stops/${stop.id}/exception`, { type: exType, note: note || null })}>
            보고
          </button>
        </div>
      )}
      {err && (
        <p role="alert" className="mt-2 text-sm text-rose-600">
          {err}
        </p>
      )}
    </li>
  );
}
