import { desc, ilike } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { auditLogs } from '@/server/db/schema';
import { PageHeader } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';

export default async function AuditPage({ searchParams }: { searchParams: Promise<{ action?: string }> }) {
  const sp = await searchParams;
  const q = sp.action?.slice(0, 50);
  const rows = await getDb()
    .select()
    .from(auditLogs)
    .where(q ? ilike(auditLogs.action, `%${q}%`) : undefined)
    .orderBy(desc(auditLogs.id))
    .limit(300);
  return (
    <>
      <PageHeader title="Audit Logs" subtitle="최근 300건 · 메타데이터의 개인정보는 저장 시 마스킹됩니다." />
      <form className="mb-3 flex gap-2">
        <input name="action" defaultValue={q ?? ''} className="input max-w-xs" placeholder="action 검색 (예: dispatch, booking)" aria-label="action 검색" />
        <button className="btn-secondary">검색</button>
      </form>
      <div className="card overflow-x-auto">
        <table className="table text-xs">
          <thead>
            <tr>
              <th>시각</th>
              <th>역할</th>
              <th>action</th>
              <th>대상</th>
              <th>IP</th>
              <th>metadata</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap">{formatSeoul(r.createdAt)}</td>
                <td>{r.actorRole}</td>
                <td className="font-mono">{r.action}</td>
                <td className="font-mono">
                  {r.resourceType}:{r.resourceId?.slice(0, 8) ?? '-'}
                </td>
                <td>{r.ip ?? '-'}</td>
                <td className="max-w-md truncate font-mono">{r.metadata ? JSON.stringify(r.metadata) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
