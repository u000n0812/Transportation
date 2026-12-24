'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, errorText } from '../client-api';
import { evaluateDesiredDate } from '@/shared/desired-date';

type Access = { token?: string; shipmentId?: string };
type Site = {
  hasElevator: boolean;
  elevatorUsable: boolean;
  floor: number;
  stairsWork: boolean;
  parkingAvailable: boolean;
  vehicleRestriction: boolean;
  ladderTruckLikely: boolean;
  moveExistingFurniture: boolean;
  disposeExistingFurniture: boolean;
  installationRequested: boolean;
  wallMount: boolean;
  accessRestrictedHours?: string | null;
  notes?: string | null;
};
type Ctx = {
  shipment: { id: string; code: string; status: string; requiredWorkers: number; requiresInstallation: boolean; siteConditions: Site | null };
  merchantName: string;
  customerName: string;
  items: Array<{ name: string; quantity: number; widthCm: number; depthCm: number; heightCm: number; weightKg: number; requiresInstallation: boolean }>;
  address: null | { postalCode: string | null; roadAddress: string; detailAddress: string | null; entranceInfo: string | null; recipientName: string | null; recipientPhone: string | null; district: string | null; serviceable: boolean };
  bookability: { bookable: boolean; earliestDate: string | null; provisional: boolean; reason: string };
  booking: null | {
    id: string;
    code: string;
    status: string;
    deliveryDate: string;
    windowStart: string;
    windowEnd: string;
    totalKrw: number;
    provisional: boolean;
    needsReschedule: boolean;
    quoteSnapshot: Quote;
    driverConfirmedAt: string | null;
    paymentDueAt: string | null;
  };
  assurance: null | {
    driverConfirmedAt: string;
    paymentDueAt: string | null;
    driverName: string;
    vehicleName: string;
    crew: number;
    requiredWorkers: number;
    plannedArrivalAt: string | null;
    inventory: string;
  };
  payment: null | { id: string; status: string; amountKrw: number };
  history: Array<{ status: string; at: string; reason: string | null }>;
  delivery: null | { plannedArrivalAt: string | null; actualArrivalAt: string | null; status: string; routeStatus: string; driverName: string; stopsAhead: number | null };
  locationMode: 'off' | 'mock' | 'live';
  pod: null | { deliveredAt: string; receiverName: string; photos: number };
  claims: Array<{ id: string; code: string; type: string; status: string; createdAt: string }>;
  cancellation: { stage: string; policy: { allowed: boolean; feeKrw: number }; note: string };
};
type Slot = { id: string; date: string; windowStart: string; windowEnd: string; status: 'OPEN' | 'LOW' | 'FULL' | 'CLOSED'; remainingUnits: number; fits: boolean; surchargeKrw: number };
type QuoteLine = { code: string; label: string; quantity: number; amountKrw: number; fieldVariable: boolean };
type Quote = { quoteId?: string; groups: Array<{ group: string; label: string; amountKrw: number }>; lineItems: QuoteLine[]; discounts: QuoteLine[]; totalKrw: number; fieldVariableKrw: number; assumptions: string[]; containsSamplePrices: boolean };

const krw = (n: number) => new Intl.NumberFormat('ko-KR').format(n) + '원';
const STATUS_KO: Record<string, string> = {
  INBOUND_PENDING: '입고 예정',
  INBOUND_CONFIRMED: '입고 예정 확정',
  ARRIVED_AT_HUB: '부산 거점 도착',
  INSPECTION_PENDING: '검수 대기',
  INSPECTED_OK: '검수 완료',
  INSPECTED_DAMAGED: '검수 중 이상 발견',
  STORED: '거점 보관 중',
  BOOKING_AVAILABLE: '예약 가능',
  BOOKED: '예약 완료',
  ALLOCATED: '기사 배정',
  LOADING: '상차 중',
  OUT_FOR_DELIVERY: '배송 출발',
  ARRIVED: '도착',
  INSTALLING: '설치 중',
  DELIVERED: '배송 완료',
  DELIVERY_FAILED: '배송 실패',
  CLAIM_OPEN: '문제 접수',
  CLAIM_RESOLVED: '문제 처리 완료',
  CANCELLED: '취소',
};
const fmtTime = (iso: string | null) => (iso ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '-');
const fmtDate = (d: string) => {
  const dt = new Date(d + 'T00:00:00Z');
  return `${dt.getUTCMonth() + 1}/${dt.getUTCDate()}(${'일월화수목금토'[dt.getUTCDay()]})`;
};

const DEFAULT_SITE: Site = {
  hasElevator: true,
  elevatorUsable: true,
  floor: 1,
  stairsWork: false,
  parkingAvailable: true,
  vehicleRestriction: false,
  ladderTruckLikely: false,
  moveExistingFurniture: false,
  disposeExistingFurniture: false,
  installationRequested: false,
  wallMount: false,
  accessRestrictedHours: '',
  notes: '',
};

function qs(access: Access) {
  return new URLSearchParams(Object.entries(access).filter((e): e is [string, string] => typeof e[1] === 'string')).toString();
}
function fetchContext(access: Access, viaLink: boolean) {
  return viaLink && access.token ? api<Ctx>(`/api/customer/booking/${encodeURIComponent(access.token)}`) : api<Ctx>(`/api/customer/context?${qs(access)}`);
}
function fetchSlots(access: Access) {
  return api<{ slots: Slot[]; blockers: string[]; today: string; horizonEnd: string; requestedDate: string | null; bookability: { earliestDate: string | null } }>(`/api/customer/slots?${qs(access)}`);
}

function newIdemKey() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random();
}

export function BookingFlow({ access, initialOpen = false }: { access: Access; initialOpen?: boolean }) {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [step, setStep] = useState<'address' | 'site' | 'slots' | 'quote' | 'pay' | 'done'>('address');
  const [editing, setEditing] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);

  const load = useCallback(async () => {
    const r = await fetchContext(access, false);
    if (!r.ok) return setErr(errorText(r));
    setCtx(r.data);
    return r.data;
  }, [access]);

  useEffect(() => {
    let alive = true;
    fetchContext(access, initialOpen).then((r) => {
      if (!alive) return;
      if (!r.ok) return setErr(errorText(r));
      const c = r.data;
      setCtx(c);
      if (!c.address || !c.address.serviceable) setStep('address');
      else if (!c.shipment.siteConditions) setStep('site');
      else setStep('slots');
    });
    return () => {
      alive = false;
    };
  }, [access, initialOpen]);

  if (err && !ctx)
    return (
      <div role="alert" className="card text-rose-700">
        {err}
      </div>
    );
  if (!ctx) return <div className="card text-sm text-slate-500">불러오는 중…</div>;

  const activeBooking = ctx.booking && ['CONFIRMED', 'COMPLETED'].includes(ctx.booking.status) ? ctx.booking : null;
  // 예약 신청 후 결제 전 (기사 확정 대기 / 기사 확정 후 결제 대기)
  const pendingRequest = ctx.booking?.status === 'PENDING_PAYMENT' ? ctx.booking : null;
  const showFlow = (!activeBooking && !pendingRequest && ctx.bookability.bookable) || editing;

  return (
    <div className="space-y-4">
      <section className="card" aria-labelledby="shipment-title">
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs text-slate-500">{ctx.merchantName}</p>
            <h2 id="shipment-title" className="text-lg font-bold">
              배송번호 {ctx.shipment.code}
            </h2>
          </div>
          <span data-testid="shipment-status" className="rounded-full bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700">
            {STATUS_KO[ctx.shipment.status] ?? ctx.shipment.status}
          </span>
        </div>
        <ul className="mt-3 space-y-1 text-sm">
          {ctx.items.map((i, k) => (
            <li key={k} className="flex flex-wrap justify-between gap-1">
              <span className="font-medium">
                {i.name} × {i.quantity}
              </span>
              <span className="text-slate-500">
                {i.widthCm}×{i.depthCm}×{i.heightCm}cm · {i.weightKg}kg
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-slate-500">필요 인원 {ctx.shipment.requiredWorkers}명{ctx.shipment.requiresInstallation ? ' · 설치 필요 상품 포함' : ''}</p>
      </section>

      {activeBooking && !editing && (
        <BookingSummary
          ctx={ctx}
          access={access}
          onChanged={load}
          onReschedule={() => {
            setRescheduling(true);
            setEditing(true);
            setStep('slots');
          }}
        />
      )}

      {pendingRequest && !editing && (
        <BookingRequest
          ctx={ctx}
          access={access}
          onChanged={load}
          onChangeDate={() => {
            setEditing(true);
            setStep('slots');
          }}
        />
      )}

      {!activeBooking && !pendingRequest && !ctx.bookability.bookable && (
        <section className="card" data-testid="not-bookable">
          <h3 className="font-semibold">아직 배송 예약을 할 수 없습니다</h3>
          <p className="mt-1 text-sm text-slate-600">{ctx.bookability.reason}</p>
          <p className="mt-2 text-xs text-slate-400">상품이 부산 거점에 입고되거나 입고일이 확정되면 알림으로 안내드립니다.</p>
        </section>
      )}

      {showFlow && (
        <>
          <Stepper step={step} />
          {ctx.bookability.provisional && (
            <p className="rounded-lg bg-blue-50 px-3 py-2 text-xs text-blue-800" role="note">
              상품이 아직 부산 거점에 입고 전입니다. 입고예정일 기준으로 {ctx.bookability.earliestDate} 이후 날짜만 예약할 수 있으며, 입고가 지연되면 일정 조정을 안내드립니다.
            </p>
          )}
          {step === 'address' && <AddressStep ctx={ctx} access={access} onDone={async () => (await load(), setStep('site'))} />}
          {step === 'site' && <SiteStep ctx={ctx} access={access} onBack={() => setStep('address')} onDone={async () => (await load(), setStep('slots'))} />}
          {(step === 'slots' || step === 'quote' || step === 'pay') && (
            <SlotQuotePay
              access={access}
              ctx={ctx}
              mode={rescheduling ? 'reschedule' : 'book'}
              onStep={setStep}
              onBack={() => (rescheduling ? (setEditing(false), setRescheduling(false)) : setStep('site'))}
              onDone={async () => {
                await load();
                setEditing(false);
                setRescheduling(false);
                setStep('done');
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

function Stepper({ step }: { step: string }) {
  const steps: Array<[string, string]> = [
    ['address', '주소'],
    ['site', '현장조건'],
    ['slots', '날짜·시간'],
    ['quote', '견적·신청'],
    ['pay', '기사 확정·결제'],
  ];
  const idx = steps.findIndex(([k]) => k === step);
  return (
    <ol className="flex gap-1 text-xs" aria-label="예약 단계">
      {steps.map(([k, label], i) => (
        <li key={k} aria-current={k === step ? 'step' : undefined} className={`flex-1 rounded-md px-1 py-1 text-center ${i <= idx ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-600'}`}>
          {label}
        </li>
      ))}
    </ol>
  );
}

function AddressStep({ ctx, access, onDone }: { ctx: Ctx; access: Access; onDone: () => void }) {
  const a = ctx.address;
  const [f, setF] = useState({
    postalCode: a?.postalCode ?? '',
    roadAddress: a?.roadAddress ?? '',
    detailAddress: a?.detailAddress ?? '',
    entranceInfo: a?.entranceInfo ?? '',
    recipientName: a?.recipientName ?? ctx.customerName,
    recipientPhone: a?.recipientPhone ?? '',
  });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        const r = await api<{ serviceable: boolean; district: string | null }>('/api/customer/address', { body: { access, address: { ...f, postalCode: f.postalCode || null } } });
        setBusy(false);
        if (!r.ok) return setErr(errorText(r));
        if (!r.data.serviceable) return setErr(`현재 서비스 지역이 아닙니다 (${r.data.district ?? '구 확인 불가'}). 시범 운영: 해운대·수영·남·부산진·동래·연제·사하·북구`);
        onDone();
      }}
    >
      <h3 className="font-semibold">배송 주소</h3>
      {a && !a.serviceable && <p className="text-sm text-rose-600">등록된 주소가 서비스 지역이 아닙니다. 주소를 확인해 주세요.</p>}
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="label" htmlFor="postal">
            우편번호
          </label>
          <input id="postal" className="input" inputMode="numeric" maxLength={5} value={f.postalCode} onChange={set('postalCode')} />
        </div>
        <div className="col-span-2">
          <label className="label" htmlFor="road">
            도로명 주소 *
          </label>
          <input id="road" className="input" required value={f.roadAddress} onChange={set('roadAddress')} placeholder="부산광역시 해운대구 …" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="detail">
          상세 주소
        </label>
        <input id="detail" className="input" value={f.detailAddress} onChange={set('detailAddress')} placeholder="동/호수" />
      </div>
      <div>
        <label className="label" htmlFor="entrance">
          공동현관 정보
        </label>
        <input id="entrance" className="input" value={f.entranceInfo} onChange={set('entranceInfo')} placeholder="예: 호출 후 개방 (비밀번호는 기사에게만 공유)" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label" htmlFor="rname">
            수령인 *
          </label>
          <input id="rname" className="input" required value={f.recipientName} onChange={set('recipientName')} />
        </div>
        <div>
          <label className="label" htmlFor="rphone">
            연락처 *
          </label>
          <input id="rphone" className="input" required inputMode="tel" value={f.recipientPhone} onChange={set('recipientPhone')} placeholder="010-0000-0000" />
        </div>
      </div>
      <p className="text-xs text-slate-400">입력한 연락처·상세주소는 암호화되어 저장되며 배송 목적(배정 기사)에만 사용됩니다.</p>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      <button className="btn-primary w-full" disabled={busy} data-testid="address-next">
        다음: 현장 조건
      </button>
    </form>
  );
}

function Check({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
      <input id={id} type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function SiteStep({ ctx, access, onBack, onDone }: { ctx: Ctx; access: Access; onBack: () => void; onDone: () => void }) {
  const [s, setS] = useState<Site>({ ...DEFAULT_SITE, installationRequested: ctx.shipment.requiresInstallation, ...(ctx.shipment.siteConditions ?? {}) });
  const [err, setErr] = useState<string | null>(null);
  const b = (k: keyof Site) => (v: boolean) => setS({ ...s, [k]: v });
  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api('/api/customer/site-conditions', { body: { access, site: { ...s, accessRestrictedHours: s.accessRestrictedHours || null, notes: s.notes || null } } });
        if (!r.ok) return setErr(errorText(r));
        onDone();
      }}
    >
      <h3 className="font-semibold">현장 조건</h3>
      <p className="text-xs text-slate-500">미리 알려주시면 현장 추가비용과 배송 실패를 줄일 수 있습니다.</p>
      <div>
        <label className="label" htmlFor="floor">
          층수
        </label>
        <input id="floor" className="input" type="number" min={-3} max={80} value={s.floor} onChange={(e) => setS({ ...s, floor: Number(e.target.value) })} />
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Check id="hasElevator" label="엘리베이터 있음" checked={s.hasElevator} onChange={(v) => setS({ ...s, hasElevator: v, elevatorUsable: v ? s.elevatorUsable : false })} />
        <Check id="elevatorUsable" label="엘리베이터에 상품 적재 가능" checked={s.elevatorUsable} onChange={b('elevatorUsable')} />
        <Check id="stairsWork" label="계단 작업 필요" checked={s.stairsWork} onChange={b('stairsWork')} />
        <Check id="parking" label="건물 앞 주차 가능" checked={s.parkingAvailable} onChange={b('parkingAvailable')} />
        <Check id="vehicleRestriction" label="차량 진입 제한 있음" checked={s.vehicleRestriction} onChange={b('vehicleRestriction')} />
        <Check id="ladder" label="사다리차 필요 예상" checked={s.ladderTruckLikely} onChange={b('ladderTruckLikely')} />
        <Check id="move" label="기존 가구 이동 필요" checked={s.moveExistingFurniture} onChange={b('moveExistingFurniture')} />
        <Check id="dispose" label="기존 가구 폐기 필요" checked={s.disposeExistingFurniture} onChange={b('disposeExistingFurniture')} />
        <Check id="install" label="설치 필요" checked={s.installationRequested} onChange={b('installationRequested')} />
        <Check id="wall" label="벽 고정 필요" checked={s.wallMount} onChange={b('wallMount')} />
      </div>
      <div>
        <label className="label" htmlFor="restrict">
          출입 제한 시간
        </label>
        <input id="restrict" className="input" value={s.accessRestrictedHours ?? ''} onChange={(e) => setS({ ...s, accessRestrictedHours: e.target.value })} placeholder="예: 12~13시 엘리베이터 사용 불가" />
      </div>
      <div>
        <label className="label" htmlFor="notes">
          특이사항
        </label>
        <textarea id="notes" className="input" rows={2} value={s.notes ?? ''} onChange={(e) => setS({ ...s, notes: e.target.value })} />
      </div>
      <p className="text-xs text-slate-400">사진 첨부는 MVP 에서 선택 사항이며 현재 화면에서는 생략됩니다.</p>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" className="btn-secondary flex-1" onClick={onBack}>
          이전
        </button>
        <button className="btn-primary flex-1" data-testid="site-next">
          다음: 날짜 선택
        </button>
      </div>
    </form>
  );
}

function SlotQuotePay({ access, ctx, mode, onStep, onBack, onDone }: { access: Access; ctx: Ctx; mode: 'book' | 'reschedule'; onStep: (s: 'slots' | 'quote' | 'pay') => void; onBack: () => void; onDone: () => void }) {
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [blockers, setBlockers] = useState<string[]>([]);
  const [date, setDate] = useState<string | null>(null);
  const [range, setRange] = useState<{ today: string; horizonEnd: string; earliestDate: string | null } | null>(null);
  const [desired, setDesired] = useState('');
  const [hold, setHold] = useState<{ holdId: string; expiresAt: string; slot: { id: string; date: string; windowStart: string; windowEnd: string } } | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const applySlots = useCallback((r: Awaited<ReturnType<typeof fetchSlots>>) => {
    if (!r.ok) return setErr(errorText(r));
    setSlots(r.data.slots);
    setBlockers(r.data.blockers);
    setRange({ today: r.data.today, horizonEnd: r.data.horizonEnd, earliestDate: r.data.bookability.earliestDate });
    // 주문 시 받은 희망일이 있으면 기본값으로 제안하고, 가능하면 그 날짜를 먼저 보여준다
    const req = r.data.requestedDate;
    if (req) setDesired((v) => v || req);
    const first = (req && r.data.slots.find((s) => s.fits && s.date === req)) || r.data.slots.find((s) => s.fits);
    setDate((d) => d ?? first?.date ?? null);
  }, []);
  const loadSlots = useCallback(async () => applySlots(await fetchSlots(access)), [access, applySlots]);

  useEffect(() => {
    let alive = true;
    fetchSlots(access).then((r) => alive && applySlots(r));
    return () => {
      alive = false;
    };
  }, [access, applySlots]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const dates = useMemo(() => {
    const m = new Map<string, Slot[]>();
    for (const s of slots ?? []) m.set(s.date, [...(m.get(s.date) ?? []), s]);
    return [...m.entries()];
  }, [slots]);
  const desiredCheck = useMemo(
    () => (desired && range && slots ? evaluateDesiredDate({ desired, today: range.today, earliestDate: range.earliestDate, horizonEnd: range.horizonEnd, dates: slots }) : null),
    [desired, range, slots],
  );
  const holdLeft = hold ? Math.max(0, Math.floor((new Date(hold.expiresAt).getTime() - now) / 1000)) : 0;

  async function pick(slot: Slot) {
    setBusy(true);
    setErr(null);
    const h = await api<typeof hold>('/api/customer/holds', { body: { access, slotId: slot.id } });
    if (!h.ok) {
      setBusy(false);
      setErr(errorText(h));
      return loadSlots();
    }
    setHold(h.data);
    const q = await api<Quote>('/api/customer/quote', { body: { access, slotId: slot.id } });
    setBusy(false);
    if (!q.ok) return setErr(errorText(q));
    setQuote(q.data);
    onStep('quote');
  }

  async function book() {
    if (!hold || !quote) return;
    setBusy(true);
    setErr(null);
    if (mode === 'reschedule' && ctx.booking) {
      const r = await api(`/api/customer/bookings/${ctx.booking.id}/reschedule`, { body: { access, holdId: hold.holdId } });
      setBusy(false);
      if (!r.ok) return setErr(errorText(r));
      return onDone();
    }
    const b = await api<{ id: string; code: string; totalKrw: number; status: string }>('/api/customer/bookings', { body: { access, holdId: hold.holdId, quoteId: quote.quoteId, expectedTotalKrw: quote.totalKrw } });
    if (!b.ok) {
      setBusy(false);
      return setErr(errorText(b));
    }
    setBusy(false);
    // 결제는 기사가 운행(차량·인원·재고)을 확정한 뒤에 진행한다
    onDone();
  }

  if (quote && hold)
    return (
      <section className="card space-y-3" data-testid="quote">
        <h3 className="font-semibold">견적 확인</h3>
        <p className="text-sm">
          {fmtDate(hold.slot.date)} {hold.slot.windowStart}~{hold.slot.windowEnd}
          <span className={`ml-2 text-xs ${holdLeft < 60 ? 'text-rose-600' : 'text-slate-500'}`} aria-live="polite">
            시간대 임시 확보 {Math.floor(holdLeft / 60)}:{String(holdLeft % 60).padStart(2, '0')} 남음
          </span>
        </p>
        <table className="table">
          <tbody>
            {quote.groups
              .filter((g) => g.amountKrw > 0)
              .map((g) => (
                <tr key={g.group}>
                  <td>{g.label}</td>
                  <td className="text-right">{krw(g.amountKrw)}</td>
                </tr>
              ))}
            {quote.discounts.map((d) => (
              <tr key={d.code}>
                <td>{d.label}</td>
                <td className="text-right text-emerald-700">{krw(d.amountKrw)}</td>
              </tr>
            ))}
            <tr>
              <td className="font-bold">총 예상 결제금액</td>
              <td className="text-right text-lg font-bold" data-testid="quote-total">
                {krw(quote.totalKrw)}
              </td>
            </tr>
          </tbody>
        </table>
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer">세부 항목</summary>
          <ul className="mt-1 space-y-0.5">
            {quote.lineItems.map((l) => (
              <li key={l.code} className="flex justify-between">
                <span>
                  {l.label} × {l.quantity} {l.fieldVariable && <b className="text-amber-700">(현장 변동 가능)</b>}
                </span>
                <span>{krw(l.amountKrw)}</span>
              </li>
            ))}
          </ul>
        </details>
        {quote.fieldVariableKrw > 0 && <p className="rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800">현장 상황에 따라 변경될 수 있는 금액: {krw(quote.fieldVariableKrw)}</p>}
        <ul className="list-inside list-disc text-xs text-slate-500">
          {quote.assumptions.map((a) => (
            <li key={a}>{a}</li>
          ))}
        </ul>
        {mode === 'book' && (
          <p className="rounded-md bg-blue-50 px-2 py-1 text-xs text-blue-800" data-testid="pay-after-driver">
            지금은 결제하지 않습니다. 기사가 이 날짜의 운행을 확정하면(차량·인원·거점 재고 확정) 알림을 보내드리고, 그때부터 24시간 안에 결제하시면 날짜가 바뀌지 않고 확정됩니다.
          </p>
        )}
        <p className="text-xs text-slate-500">
          변경/취소: {ctx.cancellation.note}. 배송 출발 이후에는 취소할 수 없습니다.
        </p>
        {err && (
          <p role="alert" className="text-sm text-rose-600">
            {err}
          </p>
        )}
        <div className="flex gap-2">
          <button
            className="btn-secondary flex-1"
            onClick={() => {
              setQuote(null);
              setHold(null);
              onStep('slots');
              loadSlots();
            }}
          >
            다른 시간 선택
          </button>
          <button className="btn-primary flex-1" disabled={busy || holdLeft === 0} onClick={book} data-testid="book-submit">
            {mode === 'reschedule' ? '이 시간으로 변경' : '이 날짜로 예약 신청'}
          </button>
        </div>
      </section>
    );

  return (
    <section className="card space-y-3" data-testid="slot-picker">
      <h3 className="font-semibold">{mode === 'reschedule' ? '변경할 날짜·시간대 선택' : '배송 날짜·시간대 선택'}</h3>
      <p className="text-xs text-slate-500">표시되는 시간대는 거점 입고 상태와 실제 배송 가능 용량(차량·인력)을 기준으로 계산됩니다.</p>
      {blockers.map((b) => (
        <p key={b} role="alert" className="text-sm text-rose-600">
          {b}
        </p>
      ))}
      {slots === null && <p className="text-sm text-slate-500">불러오는 중…</p>}
      {slots && slots.length === 0 && blockers.length === 0 && <p className="text-sm text-slate-500">예약 가능한 시간대가 없습니다.</p>}
      {slots && slots.length > 0 && (
        <div className="space-y-1 rounded-lg bg-slate-50 p-2" data-testid="desired-date">
          <label className="label" htmlFor="desired-date-input">
            받고 싶은 날
          </label>
          <input
            id="desired-date-input"
            type="date"
            className="input"
            min={range?.earliestDate ?? undefined}
            value={desired}
            onChange={(e) => {
              setDesired(e.target.value);
              if (slots.some((s) => s.fits && s.date === e.target.value)) setDate(e.target.value);
            }}
          />
          {desiredCheck && (
            <div role="status" className={`text-sm ${desiredCheck.status === 'AVAILABLE' ? 'text-emerald-700' : 'text-amber-700'}`} data-testid="desired-date-result">
              <p>{desiredCheck.message}</p>
              {desiredCheck.alternatives.length > 0 && (
                <p className="mt-1 flex flex-wrap items-center gap-1">
                  가까운 가능일:
                  {desiredCheck.alternatives.map((d) => (
                    <button key={d} type="button" className="rounded border border-brand-600 px-2 py-0.5 text-xs text-brand-700" onClick={() => setDate(d)} data-testid={`alt-${d}`}>
                      {fmtDate(d)}
                    </button>
                  ))}
                </p>
              )}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="날짜">
        {dates.map(([d, ss]) => {
          const any = ss.some((s) => s.fits);
          return (
            <button
              key={d}
              role="tab"
              aria-selected={date === d}
              disabled={!any}
              onClick={() => setDate(d)}
              data-testid={`date-${d}`}
              className={`min-w-16 rounded-lg border px-2 py-2 text-sm ${date === d ? 'border-brand-600 bg-brand-50 font-bold text-brand-700' : 'border-slate-200'} ${!any ? 'opacity-40' : ''}`}
            >
              {fmtDate(d)}
              {!any && <span className="block text-[10px]">마감</span>}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {(dates.find(([d]) => d === date)?.[1] ?? []).map((s) => {
          const label = !s.fits ? '마감' : s.status === 'LOW' ? '잔여 적음' : '가능';
          return (
            <button
              key={s.id}
              disabled={!s.fits || busy}
              onClick={() => pick(s)}
              data-testid={`slot-${s.windowStart}`}
              className={`rounded-lg border px-3 py-3 text-left ${s.fits ? 'border-slate-300 hover:border-brand-600' : 'border-slate-200 bg-slate-50 text-slate-400'}`}
            >
              <div className="flex justify-between font-semibold">
                <span>
                  {s.windowStart}~{s.windowEnd}
                </span>
                <span className={`text-xs ${label === '잔여 적음' ? 'text-amber-600' : label === '마감' ? 'text-slate-400' : 'text-emerald-600'}`}>{label}</span>
              </div>
              {s.fits && <div className="mt-1 text-xs text-slate-500">시간대 추가요금 +{krw(s.surchargeKrw)}</div>}
            </button>
          );
        })}
      </div>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      <button className="btn-secondary w-full" onClick={onBack}>
        {mode === 'reschedule' ? '변경 취소' : '이전'}
      </button>
    </section>
  );
}

function BookingRequest({ ctx, access, onChanged, onChangeDate }: { ctx: Ctx; access: Access; onChanged: () => void; onChangeDate: () => void }) {
  const b = ctx.booking!;
  const a = ctx.assurance;
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [idemKey] = useState(newIdemKey);
  const [mountedAt] = useState(() => Date.now());
  const expired = Boolean(b.paymentDueAt && new Date(b.paymentDueAt).getTime() < mountedAt);

  async function pay(simulateFailure: boolean) {
    setBusy(true);
    setErr(null);
    const p = await api<{ id: string }>('/api/payments/create', { body: { access, bookingId: b.id, idempotencyKey: idemKey, amountKrw: b.totalKrw } });
    if (!p.ok) {
      setBusy(false);
      return setErr(errorText(p));
    }
    const r = await api('/api/payments/confirm', { body: { access, paymentId: p.data.id, simulateFailure } });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r));
    onChanged();
  }

  async function cancel() {
    if (!window.confirm('예약 신청을 취소할까요?')) return;
    const r = await api(`/api/customer/bookings/${b.id}/cancel`, { body: { access, reason: '고객 요청' } });
    if (!r.ok) return setErr(errorText(r));
    onChanged();
  }

  return (
    <section className="card space-y-3" data-testid={a ? 'driver-confirmed' : 'awaiting-driver'}>
      <h3 className="font-semibold">{a ? '기사·차량 확정 — 결제하시면 이 일정으로 확정됩니다' : '예약 신청 완료 — 기사 확정 대기'}</h3>
      <dl className="grid grid-cols-3 gap-y-1 text-sm">
        <dt className="text-slate-500">신청번호</dt>
        <dd className="col-span-2 font-mono" data-testid="booking-code">
          {b.code}
        </dd>
        <dt className="text-slate-500">받는 날</dt>
        <dd className="col-span-2">
          <b>{fmtDate(b.deliveryDate)}</b> {b.windowStart}~{b.windowEnd}
        </dd>
        <dt className="text-slate-500">금액</dt>
        <dd className="col-span-2">{krw(b.totalKrw)}</dd>
      </dl>
      {!a && (
        <p className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-600">
          이 날짜의 시간대 용량은 고객님 몫으로 잡아 두었습니다. 기사가 출발 전에 운행을 확정하면 차량·인원·재고 확정 내역과 함께 결제 안내를 보내드립니다. 아직 결제되지 않았습니다.
        </p>
      )}
      {a && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2 text-sm" data-testid="assurance">
          <p className="mb-1 font-semibold text-emerald-800">결제 전 확정된 내용</p>
          <ul className="space-y-0.5 text-emerald-900">
            <li>차량: {a.vehicleName}</li>
            <li>
              기사: {a.driverName} · 작업 인원 {a.crew}명 (필요 {a.requiredWorkers}명)
            </li>
            <li>재고: {a.inventory}</li>
            <li>예상 도착: {a.plannedArrivalAt ? fmtTime(a.plannedArrivalAt) : '-'}</li>
            <li>
              결제 기한: <b data-testid="payment-due">{a.paymentDueAt ? new Date(a.paymentDueAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'}</b>
            </li>
          </ul>
          <p className="mt-1 text-xs text-emerald-800">결제 후에는 회사 사정으로 날짜를 바꾸지 않습니다. 불가피한 운영 사유가 생기면 전액 환불 또는 고객님이 고른 날짜로 재예약합니다.</p>
        </div>
      )}
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      {a && !expired && (
        <div className="space-y-2" data-testid="mock-payment">
          <button className="btn-primary w-full" disabled={busy} onClick={() => pay(false)} data-testid="pay-confirm">
            {krw(b.totalKrw)} 결제 (모의 결제 · MOCK)
          </button>
          <button className="btn-secondary w-full" disabled={busy} onClick={() => pay(true)}>
            결제 실패 시뮬레이션
          </button>
          <p className="text-xs text-slate-500">실제 PG 가 연결되지 않은 개발 모드입니다. 금액은 서버에서 재계산된 값입니다.</p>
        </div>
      )}
      {expired && <p className="text-sm text-rose-600">결제 기한이 지났습니다. 잠시 후 신청이 취소되며 다시 날짜를 고르실 수 있습니다.</p>}
      <div className="flex gap-2">
        {!a && (
          <button className="btn-secondary flex-1" onClick={onChangeDate}>
            날짜 다시 고르기
          </button>
        )}
        <button className="btn-danger flex-1" onClick={cancel}>
          신청 취소
        </button>
      </div>
    </section>
  );
}

function BookingSummary({ ctx, access, onChanged, onReschedule }: { ctx: Ctx; access: Access; onChanged: () => void; onReschedule: () => void }) {
  const b = ctx.booking!;
  const [err, setErr] = useState<string | null>(null);
  const delivered = ['DELIVERED', 'CLAIM_OPEN', 'CLAIM_RESOLVED'].includes(ctx.shipment.status);
  // 기사·차량이 확정된 예약은 날짜를 바꾸지 않는다 (취소·환불만 가능)
  const canReschedule = b.status === 'CONFIRMED' && !b.driverConfirmedAt && ctx.cancellation.stage === 'AFTER_BOOKING';
  const canCancel = b.status === 'CONFIRMED' && ['AFTER_BOOKING', 'AFTER_ALLOCATION'].includes(ctx.cancellation.stage) && ctx.cancellation.policy.allowed;
  const canChange = canReschedule || canCancel;
  return (
    <>
      <section className="card space-y-2" data-testid="booking-confirmed">
        <h3 className="font-semibold">예약 확인</h3>
        <dl className="grid grid-cols-3 gap-y-1 text-sm">
          <dt className="text-slate-500">예약번호</dt>
          <dd className="col-span-2 font-mono" data-testid="booking-code">
            {b.code}
          </dd>
          <dt className="text-slate-500">배송일</dt>
          <dd className="col-span-2">{fmtDate(b.deliveryDate)}</dd>
          <dt className="text-slate-500">시간대</dt>
          <dd className="col-span-2">
            {b.windowStart}~{b.windowEnd}
          </dd>
          <dt className="text-slate-500">주소</dt>
          <dd className="col-span-2">
            {ctx.address?.roadAddress} {ctx.address?.detailAddress}
          </dd>
          <dt className="text-slate-500">결제금액</dt>
          <dd className="col-span-2">{krw(b.totalKrw)}</dd>
        </dl>
        {b.driverConfirmedAt && <p className="rounded-md bg-emerald-50 px-2 py-1 text-xs text-emerald-800" data-testid="date-locked">차량·기사·재고가 확정된 일정입니다. 회사 사정으로 날짜를 바꾸지 않으며, 기사에게 사정이 생기면 다른 기사가 같은 날짜·시간에 배송합니다.</p>}
        {b.provisional && <p className="text-xs text-blue-700">입고 전 예약입니다. 입고가 지연되면 일정 조정을 안내드립니다.</p>}
        {b.needsReschedule && <p className="rounded-md bg-rose-50 px-2 py-1 text-xs text-rose-700">입고 일정 변경으로 배송일 조정이 필요합니다. 일정 변경을 진행해 주세요.</p>}
        <p className="text-xs text-slate-500">취소/변경 정책: {ctx.cancellation.note}</p>
        {err && (
          <p role="alert" className="text-sm text-rose-600">
            {err}
          </p>
        )}
        {canChange && (
          <div className="flex gap-2">
            {canReschedule && (
              <button className="btn-secondary flex-1" onClick={onReschedule}>
                일정 변경
              </button>
            )}
            <button
              className="btn-danger flex-1"
              onClick={async () => {
                if (!window.confirm('예약을 취소할까요?')) return;
                const r = await api(`/api/customer/bookings/${b.id}/cancel`, { body: { access, reason: '고객 요청' } });
                if (!r.ok) return setErr(errorText(r));
                onChanged();
              }}
            >
              예약 취소
            </button>
          </div>
        )}
      </section>

      <section className="card" aria-labelledby="tracking">
        <h3 id="tracking" className="font-semibold">
          배송 현황
        </h3>
        {ctx.delivery ? (
          <p className="mt-1 text-sm">
            담당 {ctx.delivery.driverName} · 예상 도착 <b>{fmtTime(ctx.delivery.plannedArrivalAt)}</b>
            {ctx.delivery.actualArrivalAt && <> · 도착 {fmtTime(ctx.delivery.actualArrivalAt)}</>}
          </p>
        ) : (
          <p className="mt-1 text-sm text-slate-500">배송 전날까지 기사가 배정되면 예상 도착 시간을 안내드립니다.</p>
        )}
        {ctx.delivery?.stopsAhead != null && (
          <p className="mt-1 text-sm" data-testid="stops-ahead">
            {ctx.delivery.stopsAhead === 0 ? (
              <b className="text-brand-600">다음 순서로 방문 예정입니다.</b>
            ) : (
              <>
                고객님 앞에 <b>{ctx.delivery.stopsAhead}곳</b>의 배송이 남아 있습니다.
              </>
            )}
            {ctx.locationMode === 'mock' && <span className="ml-1 text-xs text-slate-400">(모의 추적 · 좌표 미사용)</span>}
          </p>
        )}
        <p className="mt-1 text-xs text-slate-400">
          {ctx.locationMode === 'live'
            ? '기사 동의에 따라 배송 중에만 위치 정보가 처리되며, 보존기간 경과 후 삭제됩니다.'
            : '기사 실시간 위치 공유는 제공하지 않고 배송 순서 기준으로 안내합니다 (위치정보 관련 법률 검토 후 도입 예정).'}
        </p>
        <ol className="mt-3 space-y-1 border-l-2 border-slate-200 pl-3 text-xs">
          {ctx.history.map((h, i) => (
            <li key={i}>
              <span className="font-semibold">{STATUS_KO[h.status] ?? h.status}</span> <span className="text-slate-400">{new Date(h.at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</span>
            </li>
          ))}
        </ol>
        {ctx.pod && (
          <p className="mt-2 text-sm text-emerald-700">
            {new Date(ctx.pod.deliveredAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })} 배송 완료 · 사진 {ctx.pod.photos}장
          </p>
        )}
      </section>

      {delivered && <ClaimAndFeedback ctx={ctx} access={access} onChanged={onChanged} />}
    </>
  );
}

function ClaimAndFeedback({ ctx, access, onChanged }: { ctx: Ctx; access: Access; onChanged: () => void }) {
  const [type, setType] = useState('DAMAGE');
  const [desc, setDesc] = useState('');
  const [score, setScore] = useState(10);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">배송 결과</h3>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label htmlFor="nps">추천 의향(0~10)</label>
        <input id="nps" type="number" min={0} max={10} value={score} onChange={(e) => setScore(Number(e.target.value))} className="input w-20" />
        <button
          className="btn-secondary btn-sm"
          onClick={async () => {
            const r = await api('/api/customer/feedback', { body: { access, score } });
            setMsg(r.ok ? '평가가 저장되었습니다.' : errorText(r));
          }}
        >
          평가 저장
        </button>
      </div>
      <form
        className="space-y-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const r = await api('/api/claims', { body: { access, shipmentId: ctx.shipment.id, claimType: type, description: desc, damageStage: 'UNKNOWN', photoFileIds: [], mockPhoto: false } });
          setMsg(r.ok ? '문제가 접수되었습니다. 운영팀이 확인 후 연락드립니다.' : errorText(r));
          if (r.ok) {
            setDesc('');
            onChanged();
          }
        }}
      >
        <label className="label" htmlFor="ctype">
          문제 신고
        </label>
        <select id="ctype" className="input" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="DAMAGE">파손</option>
          <option value="WRONG_ITEM">오배송</option>
          <option value="NOT_INSTALLED">미설치</option>
          <option value="BAD_INSTALLATION">설치 불량</option>
          <option value="PROPERTY_DAMAGE">주택/시설 파손</option>
          <option value="MISSING_ITEM">누락</option>
          <option value="OTHER">기타</option>
        </select>
        <textarea className="input" rows={2} required minLength={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="내용을 입력해 주세요" aria-label="문제 내용" />
        <button className="btn-secondary w-full">문제 접수</button>
      </form>
      {ctx.claims.length > 0 && (
        <ul className="text-xs text-slate-600">
          {ctx.claims.map((c) => (
            <li key={c.id}>
              {c.code} · {c.type} · {c.status}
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
