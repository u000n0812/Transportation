'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

type P = { mode: string; baseRate: number; earlyConfirmDays: number; earlyConfirmDiscount: number; roundTripDiscount: number; minPayPerJobKrw: number; minPayPerHourKrw: number; subscriptionMonthlyKrw: number };

export function FeePolicyForm({ current, noticeDays, maxFeeRate }: { current: P & { effectiveFrom: string }; noticeDays: number; maxFeeRate: number }) {
  const router = useRouter();
  const [f, setF] = useState({
    effectiveFrom: '',
    mode: current.mode,
    baseRate: current.baseRate * 100,
    earlyConfirmDays: current.earlyConfirmDays,
    earlyConfirmDiscount: current.earlyConfirmDiscount * 100,
    roundTripDiscount: current.roundTripDiscount * 100,
    minPayPerJobKrw: current.minPayPerJobKrw,
    minPayPerHourKrw: current.minPayPerHourKrw,
    subscriptionMonthlyKrw: current.subscriptionMonthlyKrw,
    note: '',
  });
  const [msg, setMsg] = useState<string | null>(null);
  const num = (k: keyof typeof f, label: string, step = 1) => (
    <label className="block text-xs">
      <span className="label">{label}</span>
      <input type="number" step={step} className="input" value={f[k] as number} onChange={(e) => setF({ ...f, [k]: Number(e.target.value) })} />
    </label>
  );
  return (
    <section className="card space-y-2" data-testid="fee-form">
      <h2 className="font-semibold">새 정책 예약</h2>
      <p className="text-xs text-slate-500">
        적용일은 오늘부터 {noticeDays}일 이후만 가능 · 기본 수수료율 상한 {Math.round(maxFeeRate * 100)}% · 최저 보상은 낮출 수 없음
      </p>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs">
          <span className="label">적용 시작일</span>
          <input type="date" className="input" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} />
        </label>
        <label className="block text-xs">
          <span className="label">방식</span>
          <select className="input" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
            <option value="RATE">건당 수수료율</option>
            <option value="SUBSCRIPTION">월 정액 (건당 0%)</option>
          </select>
        </label>
        {num('baseRate', '기본 수수료율(%)', 0.1)}
        {num('earlyConfirmDays', '조기 확정 기준(일 전)')}
        {num('earlyConfirmDiscount', '조기 확정 할인(%p)', 0.1)}
        {num('roundTripDiscount', '왕복 할인(%p)', 0.1)}
        {num('minPayPerJobKrw', '최저 보상/건(원)', 1000)}
        {num('minPayPerHourKrw', '최저 보상/시간(원)', 1000)}
        {num('subscriptionMonthlyKrw', '월 정액(원)', 1000)}
        <label className="block text-xs">
          <span className="label">공지 문구</span>
          <input className="input" value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </label>
      </div>
      {msg && (
        <p role="alert" className="text-sm text-rose-600">
          {msg}
        </p>
      )}
      <button
        className="btn-primary w-full"
        onClick={async () => {
          setMsg(null);
          const r = await api('/api/admin/fee-policies', {
            body: {
              ...f,
              effectiveFrom: f.effectiveFrom ? `${f.effectiveFrom}T00:00:00+09:00` : '',
              baseRate: f.baseRate / 100,
              earlyConfirmDiscount: f.earlyConfirmDiscount / 100,
              roundTripDiscount: f.roundTripDiscount / 100,
              note: f.note || null,
            },
          });
          if (!r.ok) return setMsg(errorText(r));
          router.refresh();
        }}
      >
        정책 예약 (기사 보드에 공지)
      </button>
    </section>
  );
}
