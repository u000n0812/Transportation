'use client';

import { useState } from 'react';
import { api, errorText, uploadPhoto } from '../client-api';
import { TicketForm, TicketThread, type Ticket } from '../SupportThread';

type Access = { token?: string; shipmentId?: string };
export type Terms = {
  cancelStages: Record<string, { allowed: boolean; feeKrw: number }>;
  returns: { changeOfMindDays: number; defectDays: number; changeOfMindFeeKrw: number };
  failedDeliveryFeeKrw: number;
  lateGraceMinutes: number;
  lateCompensationRate: number;
};
export type ReturnOption = { reason: string; label: string; customerFeeKrw: number; costBearer: string; until: string | null };
export type AfterCareCtx = {
  shipment: { id: string; status: string };
  terms: Terms;
  returns: { options: ReturnOption[]; request: null | { code: string; status: string; customerFeeKrw: number; refundedDeliveryKrw: number } };
  extraCharges: Array<{ id: string; label: string; quantity: number; amountKrw: number; reason: string; status: string }>;
  tickets: Ticket[];
  claims: Array<{ id: string; code: string; type: string; status: string; dueAt: string | null; resolutionNote: string | null; remedy: string | null; merchantResponse: string | null }>;
};

const krw = (n: number) => n.toLocaleString('ko-KR') + '원';

/** 예약 전에 보여주는 취소·반품·보상 조건. 신청 시점 값이 예약에 저장된다 */
export function TermsNote({ terms }: { terms: Terms }) {
  const c = terms.cancelStages;
  const fee = (k: string) => (c[k]?.allowed ? (c[k].feeKrw ? `${krw(c[k].feeKrw)} 공제` : '전액 환불') : '취소 불가');
  return (
    <details className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-600" open data-testid="terms">
      <summary className="cursor-pointer font-semibold">취소·반품·보상 조건 (신청하면 이 조건으로 고정됩니다)</summary>
      <ul className="mt-1 list-inside list-disc space-y-0.5">
        <li>
          취소: 배차 전 {fee('AFTER_BOOKING')} · 배차 후 출발 전 {fee('AFTER_ALLOCATION')} · 출발 후 취소 불가. 회사 사정이면 언제나 전액 환불
        </li>
        <li>배송 실패: 회사 책임이면 전액 환불 · 부재·수령 거부면 {terms.failedDeliveryFeeKrw ? `${krw(terms.failedDeliveryFeeKrw)} 공제 후 환불` : '전액 환불'}</li>
        <li>
          지연: 약속 시간대가 끝나고 {terms.lateGraceMinutes}분 넘게 늦으면 배송비 {Math.round(terms.lateCompensationRate * 100)}% 자동 환불
        </li>
        <li>
          반품비: 단순 변심 {krw(terms.returns.changeOfMindFeeKrw)} (수령 후 {terms.returns.changeOfMindDays}일 이내) · 하자·오배송·파손 0원 (수령 후 {terms.returns.defectDays}일 이내)
        </li>
        <li>견적에 없던 현장 추가비는 고객님이 화면에서 승인해야만 청구됩니다.</li>
      </ul>
      <p className="mt-1">금액은 모두 가정값이며, 상품 대금 환불은 판매처 조건을 따릅니다.</p>
    </details>
  );
}

/** 기사가 제안한 현장 추가 작업: 승인하지 않으면 청구되지 않는다 */
export function ExtraChargePanel({ ctx, access, onChanged }: { ctx: AfterCareCtx; access: Access; onChanged: () => void }) {
  const [err, setErr] = useState<string | null>(null);
  const open = ctx.extraCharges.filter((x) => x.status === 'PROPOSED');
  const approved = ctx.extraCharges.filter((x) => x.status === 'APPROVED');
  if (!open.length && !approved.length) return null;
  const decide = async (id: string, approve: boolean) => {
    const r = await api(`/api/customer/extra-charges/${id}`, { body: { access, approve } });
    setErr(r.ok ? null : errorText(r));
    onChanged();
  };
  return (
    <section className="card space-y-2 border-amber-300" data-testid="extra-charges">
      <h3 className="font-semibold">현장 추가 작업</h3>
      {open.map((x) => (
        <div key={x.id} className="rounded-lg bg-amber-50 p-3 text-sm">
          <p>
            <b>
              {x.label} ×{x.quantity} · {krw(x.amountKrw)}
            </b>
          </p>
          <p className="text-slate-600">사유: {x.reason}</p>
          <p className="text-xs text-slate-500">공개 가격표 금액입니다. 승인하지 않으면 청구되지 않으며, 기사에게 현금을 줄 필요가 없습니다.</p>
          <div className="mt-2 flex gap-2">
            <button className="btn-secondary flex-1" onClick={() => decide(x.id, false)}>
              거절
            </button>
            <button className="btn-primary flex-1" onClick={() => decide(x.id, true)} data-testid="extra-approve">
              승인하고 결제 (모의)
            </button>
          </div>
        </div>
      ))}
      {approved.map((x) => (
        <p key={x.id} className="text-xs text-slate-600">
          승인: {x.label} ×{x.quantity} · {krw(x.amountKrw)}
        </p>
      ))}
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
    </section>
  );
}

const CLAIM_TYPES: Array<[string, string]> = [
  ['DAMAGE', '파손'],
  ['WRONG_ITEM', '주문과 다른 상품'],
  ['QUALITY_DEFECT', '품질·하자'],
  ['NOT_RECEIVED', '완료로 떴는데 못 받았어요'],
  ['MISSING_ITEM', '누락'],
  ['NOT_INSTALLED', '미설치'],
  ['BAD_INSTALLATION', '설치 불량'],
  ['PROPERTY_DAMAGE', '주택/시설 파손'],
  ['OTHER', '기타'],
];
const CLAIM_STATUS: Record<string, string> = { OPEN: '접수', INVESTIGATING: '확인 중', MERCHANT_REVIEW: '판매처 확인 중', CARRIER_REVIEW: '배송사 확인 중', RESOLVED: '처리 완료', REJECTED: '반려' };
const REMEDY: Record<string, string> = { DELIVERY_FEE_REFUND: '배송비 환불', COMPENSATION: '손해 보상', REPAIR: '수리', EXCHANGE: '교환', RETURN: '반품' };
const day = (d: string) => new Date(d).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ClaimForm({ ctx, access, onChanged }: { ctx: AfterCareCtx; access: Access; onChanged: () => void }) {
  const [type, setType] = useState('DAMAGE');
  const [desc, setDesc] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api('/api/claims', { body: { access, shipmentId: ctx.shipment.id, claimType: type, description: desc, damageStage: 'UNKNOWN', photoFileIds: photos, mockPhoto: false } });
        setMsg(r.ok ? '문제가 접수되었습니다. 처리 기한과 결과가 아래에 표시됩니다.' : errorText(r));
        if (r.ok) {
          setDesc('');
          setPhotos([]);
          onChanged();
        }
      }}
    >
      <label className="label" htmlFor="ctype">
        문제 신고
      </label>
      <select id="ctype" className="input" value={type} onChange={(e) => setType(e.target.value)}>
        {CLAIM_TYPES.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <textarea className="input" rows={2} required minLength={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="내용을 입력해 주세요" aria-label="문제 내용" />
      <input
        type="file"
        aria-label="문제 사진"
        accept="image/jpeg,image/png,image/webp"
        className="text-xs"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const r = await uploadPhoto(f, 'CLAIM', ctx.shipment.id, access.token);
          if (r.ok) setPhotos((v) => [...v, r.data.id]);
          else setMsg(errorText(r));
        }}
      />
      {photos.length > 0 && <p className="text-xs text-emerald-700">사진 {photos.length}장 첨부</p>}
      <button className="btn-secondary w-full" data-testid="claim-submit">
        문제 접수
      </button>
      {msg && (
        <p role="status" className="text-sm text-slate-700">
          {msg}
        </p>
      )}
    </form>
  );
}

function ClaimList({ claims }: { claims: AfterCareCtx['claims'] }) {
  return (
    <ul className="space-y-1 text-xs text-slate-600" data-testid="claim-list">
      {claims.map((c) => (
        <li key={c.id}>
          <b>{CLAIM_TYPES.find(([k]) => k === c.type)?.[1] ?? c.type}</b> · {CLAIM_STATUS[c.status] ?? c.status}
          {c.dueAt && !['RESOLVED', 'REJECTED'].includes(c.status) && ` · ${day(c.dueAt)}까지 처리`}
          {c.merchantResponse && <span className="block">판매처: {c.merchantResponse}</span>}
          {c.resolutionNote && (
            <span className="block">
              결과: {c.remedy && REMEDY[c.remedy] ? `${REMEDY[c.remedy]} — ` : ''}
              {c.resolutionNote}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function ReturnForm({ ctx, access, onChanged }: { ctx: AfterCareCtx; access: Access; onChanged: () => void }) {
  const [reason, setReason] = useState(ctx.returns.options[0]!.reason);
  const [desc, setDesc] = useState('');
  const [date, setDate] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const opt = ctx.returns.options.find((o) => o.reason === reason) ?? ctx.returns.options[0]!;
  return (
    <form
      className="mt-2 space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!window.confirm(`고객 부담액 ${krw(opt.customerFeeKrw)}으로 반품을 요청할까요?`)) return;
        const r = await api('/api/customer/returns', { body: { access, reason: opt.reason, description: desc || null, desiredPickupDate: date || null, expectedFeeKrw: opt.customerFeeKrw } });
        if (!r.ok) return setErr(errorText(r));
        onChanged();
      }}
    >
      <select aria-label="반품 사유" className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
        {ctx.returns.options.map((o) => (
          <option key={o.reason} value={o.reason}>
            {o.label}
          </option>
        ))}
      </select>
      <p className="text-sm" data-testid="return-fee">
        고객 부담액 <b>{krw(opt.customerFeeKrw)}</b>
        {opt.costBearer === 'SELLER_OR_CARRIER' && ' · 회수가 끝나면 배송비도 환불'}
        {opt.until && <span className="text-xs text-slate-500"> · {day(opt.until)}까지 요청 가능</span>}
      </p>
      <label className="label" htmlFor="rdate">
        회수 희망일 (선택)
      </label>
      <input id="rdate" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
      <textarea aria-label="반품 상세" className="input" rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="상세 내용 (선택)" />
      <button className="btn-secondary w-full" data-testid="return-submit">
        이 금액으로 반품 요청
      </button>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
    </form>
  );
}

/** 어떤 상태에서든 보이는 하단 영역: 반품, 문의 (전화 연결을 기다리지 않고 기록과 답변 기한이 남는 창구) */
export function AfterCare({ ctx, access, onChanged, areaHint }: { ctx: AfterCareCtx; access: Access; onChanged: () => void; areaHint: boolean }) {
  const req = ctx.returns.request;
  return (
    <>
      {ctx.claims.length > 0 && (
        <section className="card">
          <h3 className="mb-1 font-semibold">접수된 문제</h3>
          <ClaimList claims={ctx.claims} />
        </section>
      )}
      {req && (
        <section className="card text-sm" data-testid="return-status">
          <h3 className="font-semibold">반품 {req.status === 'COMPLETED' ? '완료' : '접수됨'}</h3>
          <p>
            {req.code} · 고객 부담액 {krw(req.customerFeeKrw)}
            {req.refundedDeliveryKrw > 0 && ` · 배송비 ${krw(req.refundedDeliveryKrw)} 환불`}
          </p>
        </section>
      )}
      {ctx.returns.options.length > 0 && (
        <details className="card" data-testid="return-panel">
          <summary className="cursor-pointer font-semibold">{ctx.returns.options.some((o) => o.until) ? '반품 요청' : '배송 전 반품(구매 취소) 요청'}</summary>
          <ReturnForm ctx={ctx} access={access} onChanged={onChanged} />
        </details>
      )}
      <details className="card" open={ctx.tickets.length > 0} data-testid="support-panel">
        <summary className="cursor-pointer font-semibold">문의하기</summary>
        <div className="mt-2 space-y-2">
          {areaHint && <p className="text-xs text-slate-500">서비스 지역이 아니면 &quot;서비스 지역 요청&quot;으로 남겨 주세요. 가능 여부를 답변드립니다.</p>}
          {ctx.tickets.map((t) => (
            <TicketThread key={t.id} ticket={t} access={access} onChanged={onChanged} />
          ))}
          <TicketForm key={areaHint ? 'area' : 'general'} access={access} categories={areaHint ? ['AREA_REQUEST', 'SCHEDULE', 'OTHER'] : ['DELIVERY_STATUS', 'SCHEDULE', 'PAYMENT', 'AREA_REQUEST', 'OTHER']} onDone={onChanged} />
        </div>
      </details>
    </>
  );
}
