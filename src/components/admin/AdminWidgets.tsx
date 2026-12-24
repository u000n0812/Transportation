'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText, uploadPhoto } from '../client-api';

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

const CLAIM_STATUS: Array<[string, string]> = [
  ['OPEN', '접수'],
  ['INVESTIGATING', '확인 중'],
  ['MERCHANT_REVIEW', '판매처 확인'],
  ['CARRIER_REVIEW', '배송사 확인'],
  ['RESOLVED', '처리 완료'],
  ['REJECTED', '반려'],
];

/** 클레임 처리: 종결하려면 책임 주체·조치·고객에게 보일 결과가 필요하다 */
export function ClaimStatusForm({ claimId, status, responsibility, remedy }: { claimId: string; status: string; responsibility: string | null; remedy: string | null }) {
  const router = useRouter();
  const [s, setS] = useState(status);
  const [resp, setResp] = useState(responsibility ?? '');
  const [rem, setRem] = useState(remedy ?? '');
  const [comp, setComp] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <select aria-label="클레임 상태" className="input w-32 py-1" value={s} onChange={(e) => setS(e.target.value)}>
        {CLAIM_STATUS.map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
      <select aria-label="책임 주체" className="input w-32 py-1" value={resp} onChange={(e) => setResp(e.target.value)}>
        <option value="">책임 주체</option>
        <option value="MERCHANT">판매처</option>
        <option value="CARRIER">배송사</option>
        <option value="CUSTOMER">고객</option>
        <option value="UNKNOWN">확인 불가</option>
      </select>
      <select aria-label="조치" className="input w-32 py-1" value={rem} onChange={(e) => setRem(e.target.value)}>
        <option value="">조치</option>
        <option value="DELIVERY_FEE_REFUND">배송비 환불</option>
        <option value="COMPENSATION">손해 보상</option>
        <option value="REPAIR">수리</option>
        <option value="EXCHANGE">교환</option>
        <option value="RETURN">반품</option>
        <option value="NONE">조치 없음</option>
      </select>
      {rem === 'COMPENSATION' && <input aria-label="보상액" className="input w-32 py-1" type="number" min={0} value={comp} onChange={(e) => setComp(e.target.value)} placeholder="보상액(기록)" />}
      <input aria-label="처리 결과" className="input w-56 py-1" value={note} onChange={(e) => setNote(e.target.value)} placeholder="처리 결과 (고객에게 보임)" />
      <button
        className="btn-secondary btn-sm"
        onClick={async () => {
          setErr(null);
          const r = await api(`/api/admin/claims/${claimId}`, {
            method: 'PATCH',
            body: { status: s, resolutionNote: note || null, ...(resp ? { responsibility: resp } : {}), ...(rem ? { remedy: rem } : {}), ...(comp ? { compensationKrw: Number(comp) } : {}) },
          });
          if (!r.ok) return setErr(errorText(r));
          setNote('');
          router.refresh();
        }}
      >
        저장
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
  const [photoIds, setPhotoIds] = useState<string[]>([]);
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
            <input
              aria-label="검수 사진"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="text-xs"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                const r = await uploadPhoto(f, 'INBOUND_INSPECTION', shipmentId);
                if (r.ok) setPhotoIds((v) => [...v, r.data.id]);
                else setMsg(errorText(r));
              }}
            />
            {(
              [
                ['OK', '검수 정상: 파손 없음, 모델·수량 일치', 'btn-primary btn-sm', 'admin-inspect-ok'],
                ['DAMAGED', '파손', 'btn-danger btn-sm', 'admin-inspect-damaged'],
                ['MISMATCH', '다른 상품·수량', 'btn-danger btn-sm', 'admin-inspect-mismatch'],
              ] as const
            ).map(([result, label, cls, tid]) => (
              <button key={result} className={cls} data-testid={tid} onClick={() => call({ action: 'inspect', result, notes: notes || null, mockPhoto: photoIds.length === 0, photoFileIds: photoIds })}>
                {label}
              </button>
            ))}
            <span className="text-xs text-slate-500">{photoIds.length ? `사진 ${photoIds.length}장` : '사진이 없으면 개발용 모의 사진을 씁니다. 운영 환경에서는 실제 사진이 필수입니다.'}</span>
          </>
        )}
        {hasActiveBooking && (
          <button className="btn-danger btn-sm" onClick={() => {
            const why = window.prompt('회사 사정 취소는 고객에게 전액 환불됩니다. 고객에게 보일 사유를 입력하세요.');
            if (why?.trim()) void call({ action: 'cancel_booking', reason: why.trim() });
          }}>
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
