'use client';

import { useRouter } from 'next/navigation';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { api, errorText, type ApiResult } from '../client-api';

/**
 * 배차 보드 드래그앤드롭 (feature flag: feature_flags.dragDropDispatch).
 * - 미배차 카드 → 팀 카드: 수동 배정 (/api/admin/routes/{teamId}/assign)
 * - stop → 다른 팀 카드: 팀 변경 (해제 + 재배정을 서버에서 원자적으로 처리)
 * - stop → 같은 팀의 다른 stop 위: 순서 변경
 * 제약 위반이면 확인 후 강제 배정한다. 터치 기기(HTML5 DnD 미지원)는 기존 버튼(배정/↑↓)을 그대로 쓴다.
 */
type Drag = { kind: 'shipment'; shipmentId: string; code: string } | { kind: 'stop'; stopId: string; teamId: string; code: string };
type Ctx = { enabled: boolean; drag: Drag | null; setDrag: (d: Drag | null) => void; busy: boolean; run: (fn: (force: boolean) => Promise<ApiResult<unknown>>, label: string) => Promise<void> };
const DndCtx = createContext<Ctx | null>(null);
const MIME = 'application/x-bigslot-dispatch';

export function DispatchDndProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const router = useRouter();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err' | 'warn'; text: string } | null>(null);
  const run = async (fn: (force: boolean) => Promise<ApiResult<unknown>>, label: string) => {
    setBusy(true);
    let r = await fn(false);
    if (!r.ok && r.error.code === 'CONFLICT' && (r.error.details as { violations?: string[] } | undefined)?.violations?.length) {
      if (window.confirm(`${errorText(r)}\n\n제약 위반을 감수하고 강제 배정할까요? (위반 내역은 기록됩니다)`)) r = await fn(true);
    }
    setBusy(false);
    if (!r.ok) setMsg({ tone: 'err', text: `${label} 실패: ${errorText(r)}` });
    else {
      const d = r.data as { forced?: boolean; violations?: string[] } | undefined;
      setMsg(d?.forced || d?.violations?.length ? { tone: 'warn', text: `${label} 완료 · 제약 위반 경고: ${(d.violations ?? []).join(', ')}` } : { tone: 'ok', text: `${label} 완료` });
    }
    router.refresh();
  };
  return (
    <DndCtx.Provider value={{ enabled, drag, setDrag, busy, run }}>
      {enabled && (
        <p className="mb-2 hidden text-xs text-slate-500 md:block">카드를 끌어 팀에 놓으면 배정되고, 같은 팀 안에서 끌어 놓으면 순서가 바뀝니다. 진행·완료 stop 앞으로는 옮길 수 없습니다.</p>
      )}
      {msg && (
        <p role="status" data-testid="dnd-status" className={`mb-2 text-sm ${msg.tone === 'err' ? 'text-rose-700' : msg.tone === 'warn' ? 'text-amber-700' : 'text-emerald-700'}`}>
          {msg.text}
        </p>
      )}
      <div aria-busy={busy}>{children}</div>
    </DndCtx.Provider>
  );
}

function useDnd() {
  return useContext(DndCtx);
}

function readDrag(e: React.DragEvent): Drag | null {
  try {
    return JSON.parse(e.dataTransfer.getData(MIME)) as Drag;
  } catch {
    return null;
  }
}

export function DraggableItem({ data, children, className }: { data: Drag; children: ReactNode; className?: string }) {
  const ctx = useDnd();
  if (!ctx?.enabled) return <div className={className}>{children}</div>;
  return (
    <div
      draggable
      data-testid={`drag-${data.code}`}
      aria-roledescription="끌어서 이동 가능"
      className={`${className ?? ''} cursor-grab active:cursor-grabbing ${ctx.drag && JSON.stringify(ctx.drag) === JSON.stringify(data) ? 'opacity-50' : ''}`}
      onDragStart={(e) => {
        e.dataTransfer.setData(MIME, JSON.stringify(data));
        e.dataTransfer.effectAllowed = 'move';
        ctx.setDrag(data);
      }}
      onDragEnd={() => ctx.setDrag(null)}
    >
      {children}
    </div>
  );
}

/** 팀 카드 전체: 미배차 카드 또는 다른 팀 stop 을 놓으면 이 팀에 배정 */
export function TeamDropZone({ teamId, teamName, canDrop, children, className }: { teamId: string; teamName: string; canDrop: boolean; children: ReactNode; className?: string }) {
  const ctx = useDnd();
  const [over, setOver] = useState(false);
  if (!ctx?.enabled || !canDrop) return <div className={className}>{children}</div>;
  const accepts = (d: Drag | null) => d && (d.kind === 'shipment' || d.teamId !== teamId);
  return (
    <div
      data-testid={`drop-team-${teamName}`}
      className={`${className ?? ''} ${over ? 'ring-2 ring-brand-500' : ''}`}
      onDragOver={(e) => {
        if (!accepts(ctx.drag)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        setOver(false);
        const d = readDrag(e);
        if (!accepts(d) || !d) return;
        e.preventDefault();
        ctx.setDrag(null);
        if (d.kind === 'shipment') await ctx.run((force) => api(`/api/admin/routes/${teamId}/assign`, { body: { shipmentId: d.shipmentId, force } }), `${d.code} → ${teamName} 배정`);
        else await ctx.run((force) => api(`/api/admin/stops/${d.stopId}`, { body: { action: 'transfer', teamId, force } }), `${d.code} → ${teamName} 이동`);
      }}
    >
      {children}
    </div>
  );
}

/** 같은 팀 stop 위에 놓으면 그 위치로 순서 변경 */
export function StopDropTarget({ teamId, index, children, className }: { teamId: string; index: number; children: ReactNode; className?: string }) {
  const ctx = useDnd();
  const [over, setOver] = useState(false);
  if (!ctx?.enabled) return <li className={className}>{children}</li>;
  const accepts = (d: Drag | null) => d?.kind === 'stop' && d.teamId === teamId;
  return (
    <li
      className={`${className ?? ''} ${over ? 'border-t-4 border-t-brand-500' : ''}`}
      onDragOver={(e) => {
        if (!accepts(ctx.drag)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        setOver(false);
        const d = readDrag(e);
        if (!d || d.kind !== 'stop' || d.teamId !== teamId) return;
        e.preventDefault();
        e.stopPropagation();
        ctx.setDrag(null);
        await ctx.run(() => api(`/api/admin/stops/${d.stopId}`, { body: { action: 'reorder', toIndex: index } }), `${d.code} 순서 변경`);
      }}
    >
      {children}
    </li>
  );
}
