'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from './client-api';

export const CATEGORY_KO: Record<string, string> = { SCHEDULE: '일정', DELIVERY_STATUS: '배송 상태', PAYMENT: '결제·환불', AREA_REQUEST: '서비스 지역 요청', FIELD_HELP: '현장 도움', SETTLEMENT: '정산', OTHER: '기타' };
const AUTHOR_KO: Record<string, string> = { CUSTOMER: '고객', DRIVER: '기사', MERCHANT: '판매사', STAFF: '운영팀' };
const STATUS_KO: Record<string, string> = { OPEN: '답변 대기', ANSWERED: '답변 완료', CLOSED: '종료' };
const when = (d: string | Date) => new Date(d).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export type Ticket = { id: string; code: string; category: string; status: string; dueAt: string | Date; messages: Array<{ author: string; body: string; at: string | Date }> };
type Access = { token?: string; shipmentId?: string };

/** 문의 남기기. 접수 즉시 답변 기한을 보여준다 */
export function TicketForm({ shipmentId, access, categories, onDone }: { shipmentId?: string; access?: Access; categories: string[]; onDone?: () => void }) {
  const router = useRouter();
  const [cat, setCat] = useState(categories[0]!);
  const [body, setBody] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      data-testid="ticket-form"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api<{ code: string; dueAt: string }>('/api/support', { body: { category: cat, body, shipmentId, access } });
        if (!r.ok) return setMsg(errorText(r));
        setBody('');
        setMsg(`접수했습니다 (${r.data.code}). ${when(r.data.dueAt)}까지 답변드립니다.`);
        onDone?.();
        router.refresh();
      }}
    >
      {categories.length > 1 && (
        <select aria-label="문의 유형" className="input" value={cat} onChange={(e) => setCat(e.target.value)}>
          {categories.map((c) => (
            <option key={c} value={c}>
              {CATEGORY_KO[c]}
            </option>
          ))}
        </select>
      )}
      <textarea aria-label="문의 내용" className="input" rows={2} required minLength={2} maxLength={1000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="내용을 입력해 주세요" />
      <button className="btn-secondary w-full" data-testid="ticket-submit">
        문의 남기기
      </button>
      {msg && (
        <p role="status" className="text-sm text-slate-700">
          {msg}
        </p>
      )}
    </form>
  );
}

export function TicketThread({ ticket, access, staff, title, overdue, onChanged }: { ticket: Ticket; access?: Access; staff?: boolean; title?: string; overdue?: boolean; onChanged?: () => void }) {
  const router = useRouter();
  const [body, setBody] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const send = async (close: boolean) => {
    const r = await api(`/api/support/${ticket.id}/messages`, { body: { body, close, access } });
    if (!r.ok) return setErr(errorText(r));
    setErr(null);
    setBody('');
    onChanged?.();
    router.refresh();
  };
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm" data-testid={`ticket-${ticket.code}`}>
      <div className="flex flex-wrap justify-between gap-1 text-xs text-slate-500">
        <span>
          {title ? `${title} · ` : ''}
          {CATEGORY_KO[ticket.category]} · {ticket.code}
        </span>
        <span className={overdue ? 'font-semibold text-rose-600' : ''}>
          {STATUS_KO[ticket.status]}
          {ticket.status === 'OPEN' && ` · ${when(ticket.dueAt)}까지${overdue ? ' (초과)' : ''}`}
        </span>
      </div>
      <ul className="mt-1 space-y-1">
        {ticket.messages.map((m, i) => (
          <li key={i} className={m.author === 'STAFF' ? 'text-brand-700' : ''}>
            <b>{AUTHOR_KO[m.author]}</b> {m.body} <span className="text-xs text-slate-400">{when(m.at)}</span>
          </li>
        ))}
      </ul>
      {(staff || ticket.status !== 'CLOSED') && (
        <div className="mt-2 flex flex-wrap gap-1">
          <input aria-label={staff ? '답변' : '추가 문의'} className="input min-w-40 flex-1 py-1" value={body} onChange={(e) => setBody(e.target.value)} />
          <button className="btn-secondary btn-sm" disabled={!body.trim()} onClick={() => send(false)}>
            {staff ? '답변' : '보내기'}
          </button>
          {staff && (
            <button className="btn-secondary btn-sm" disabled={!body.trim()} onClick={() => send(true)}>
              답변 후 종료
            </button>
          )}
        </div>
      )}
      {err && <p className="text-xs text-rose-600">{err}</p>}
    </div>
  );
}
