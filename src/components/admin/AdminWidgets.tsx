'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

/** 숫자 1개 인라인 수정 (가격 규칙 금액, 슬롯 capacity 등) */
export function InlineNumber({ endpoint, field, value, method = 'PATCH', extra, label, min = 0 }: { endpoint: string; field: string; value: number; method?: string; extra?: Record<string, unknown>; label: string; min?: number }) {
  const router = useRouter();
  const [v, setV] = useState(String(value));
  const [err, setErr] = useState<string | null>(null);
  const dirty = Number(v) !== value;
  return (
    <span className="inline-flex flex-col">
      <span className="inline-flex items-center gap-1">
        <input aria-label={label} className="input w-24 py-1" type="number" min={min} value={v} onChange={(e) => setV(e.target.value)} />
        {dirty && (
          <button
            className="btn-primary btn-sm"
            onClick={async () => {
              const r = await api(endpoint, { method, body: { ...extra, [field]: Number(v) } });
              if (!r.ok) return setErr(errorText(r));
              setErr(null);
              router.refresh();
            }}
          >
            저장
          </button>
        )}
      </span>
      {err && <span className="text-xs text-rose-600">{err}</span>}
    </span>
  );
}

/** SystemSetting JSON 편집 */
export function JsonSettingEditor({ settingKey, value, description }: { settingKey: string; value: unknown; description: string }) {
  const router = useRouter();
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <div className="card space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="font-mono text-sm font-semibold">{settingKey}</h3>
        <button
          className="btn-primary btn-sm"
          onClick={async () => {
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch {
              return setMsg('JSON 형식 오류');
            }
            const r = await api(`/api/admin/settings/${settingKey}`, { method: 'PUT', body: { value: parsed } });
            setMsg(r.ok ? '저장됨' : errorText(r));
            if (r.ok) router.refresh();
          }}
        >
          저장
        </button>
      </div>
      <p className="text-xs text-slate-500">{description}</p>
      <textarea aria-label={`${settingKey} 값`} className="input font-mono text-xs" rows={Math.min(18, text.split('\n').length + 1)} value={text} onChange={(e) => setText(e.target.value)} />
      {msg && <p className="text-xs">{msg}</p>}
    </div>
  );
}

/** 클레임 상태 변경 */
export function ClaimStatusForm({ claimId, status }: { claimId: string; status: string }) {
  const router = useRouter();
  const [s, setS] = useState(status);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <select aria-label="클레임 상태" className="input w-40 py-1" value={s} onChange={(e) => setS(e.target.value)}>
        {['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW', 'RESOLVED', 'REJECTED'].map((x) => (
          <option key={x}>{x}</option>
        ))}
      </select>
      <input aria-label="처리 메모" className="input w-40 py-1" value={note} onChange={(e) => setNote(e.target.value)} placeholder="처리 메모" />
      <button
        className="btn-secondary btn-sm"
        onClick={async () => {
          const r = await api(`/api/admin/claims/${claimId}`, { method: 'PATCH', body: { status: s, resolutionNote: note || null } });
          if (!r.ok) return setErr(errorText(r));
          router.refresh();
        }}
      >
        변경
      </button>
      {err && <span className="text-xs text-rose-600">{err}</span>}
    </div>
  );
}

/** 운영자 shipment 조작: 입고 도착 / 검수 / 수동 상태 전이 / 예약 취소 */
export function AdminShipmentActions({ shipmentId, status, nextStatuses, hasActiveBooking }: { shipmentId: string; status: string; nextStatuses: string[]; hasActiveBooking: boolean }) {
  const router = useRouter();
  const [to, setTo] = useState(nextStatuses[0] ?? '');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const endpoint = `/api/admin/shipments/${shipmentId}`;
  const call = async (body: unknown) => {
    const r = await api(endpoint, { body });
    setMsg(r.ok ? '처리되었습니다.' : errorText(r));
    if (r.ok) router.refresh();
  };
  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">운영 조치</h3>
      <div className="flex flex-wrap gap-2">
        {['INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(status) && (
          <button className="btn-primary btn-sm" onClick={() => call({ action: 'arrive' })} data-testid="admin-arrive">
            거점 도착 처리
          </button>
        )}
        {status === 'INSPECTION_PENDING' && (
          <>
            <input aria-label="검수 메모" className="input w-48 py-1" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="검수 메모" />
            <button className="btn-primary btn-sm" onClick={() => call({ action: 'inspect', result: 'OK', notes: notes || null, mockPhoto: true, photoFileIds: [] })} data-testid="admin-inspect-ok">
              검수 정상 (보관)
            </button>
            <button className="btn-danger btn-sm" onClick={() => call({ action: 'inspect', result: 'DAMAGED', notes: notes || '입고 파손', mockPhoto: true, photoFileIds: [] })}>
              검수 파손
            </button>
          </>
        )}
        {hasActiveBooking && (
          <button className="btn-danger btn-sm" onClick={() => window.confirm('예약을 취소할까요? (취소 정책에 따라 환불)') && call({ action: 'cancel_booking', reason: '운영자 취소' })}>
            예약 취소
          </button>
        )}
      </div>
      {nextStatuses.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">수동 상태 변경</span>
          <select aria-label="다음 상태" className="input w-56 py-1" value={to} onChange={(e) => setTo(e.target.value)}>
            {nextStatuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <input aria-label="변경 사유" className="input w-56 py-1" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="사유 (필수, 감사로그 기록)" />
          <button className="btn-secondary btn-sm" disabled={!reason} onClick={() => call({ action: 'transition', to, reason })}>
            변경
          </button>
        </div>
      )}
      <p className="text-xs text-slate-400">모든 변경은 상태머신 규칙 검사 후 ShipmentStatusHistory 와 감사 로그에 기록됩니다.</p>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </section>
  );
}

/** 배차 보드: 미배차 건을 팀에 수동 배정 */
export function AssignControl({ shipmentId, teams }: { shipmentId: string; teams: Array<{ teamId: string; label: string }> }) {
  const router = useRouter();
  const [team, setTeam] = useState(teams[0]?.teamId ?? '');
  const [err, setErr] = useState<string | null>(null);
  const [warn, setWarn] = useState<string | null>(null);
  const assign = async (force: boolean) => {
    const r = await api<{ forced: boolean; violations: string[] }>(`/api/admin/routes/${team}/assign`, { body: { shipmentId, force } });
    if (!r.ok) {
      setErr(errorText(r));
      return;
    }
    setErr(null);
    setWarn(r.data.forced || r.data.violations.length ? `제약 위반 경고: ${r.data.violations.join(', ')}` : null);
    router.refresh();
  };
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <select aria-label="배정 팀" className="input w-40 py-1 text-xs" value={team} onChange={(e) => setTeam(e.target.value)}>
        {teams.map((t) => (
          <option key={t.teamId} value={t.teamId}>
            {t.label}
          </option>
        ))}
      </select>
      <button className="btn-secondary btn-sm" onClick={() => assign(false)} data-testid={`assign-${shipmentId}`}>
        배정
      </button>
      {err && (
        <>
          <button className="btn-danger btn-sm" onClick={() => assign(true)} title="제약 위반을 감수하고 강제 배정">
            강제 배정
          </button>
          <span className="w-full text-xs text-rose-600">{err}</span>
        </>
      )}
      {warn && <span className="w-full text-xs text-amber-700">{warn}</span>}
    </div>
  );
}

/** 자동 배차 결과 표시 */
export function PlanButtons({ date }: { date: string }) {
  const router = useRouter();
  const [res, setRes] = useState<null | { allocated: number; unassigned: Array<{ code: string; reasons: string[] }>; notReady?: Array<{ code: string; status: string }>; warnings?: string[] }>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (mode: 'plan' | 'replan') => {
    if (mode === 'replan' && !window.confirm('잠금되지 않은 대기 stop 을 재배치합니다. 진행할까요?')) return;
    setBusy(true);
    const r = await api<NonNullable<typeof res>>(`/api/admin/routes/${mode}`, { body: { date } });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r));
    setErr(null);
    setRes(r.data);
    router.refresh();
  };
  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <button className="btn-primary btn-sm" disabled={busy} onClick={() => run('plan')} data-testid="auto-plan">
          자동 배차 (기존 배정 유지)
        </button>
        <button className="btn-secondary btn-sm" disabled={busy} onClick={() => run('replan')}>
          Replan (잠금 제외 재배치)
        </button>
      </div>
      {err && <p className="text-sm text-rose-600">{err}</p>}
      {res && (
        <div className="rounded-md bg-slate-50 p-2 text-xs" data-testid="plan-result">
          <p>
            배정 {res.allocated}건 · 미배정 {res.unassigned.length}건{res.notReady?.length ? ` · 입고 미완료 ${res.notReady.length}건` : ''}
          </p>
          {res.unassigned.map((u) => (
            <p key={u.code} className="text-rose-700">
              {u.code}: {u.reasons.join(', ')}
            </p>
          ))}
          {res.notReady?.map((u) => (
            <p key={u.code} className="text-amber-700">
              {u.code}: 아직 배차 불가 상태 ({u.status})
            </p>
          ))}
          {res.warnings?.map((w) => (
            <p key={w} className="text-amber-700">
              {w}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
