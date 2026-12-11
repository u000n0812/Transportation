import { requirePageUser } from '@/server/auth/page';
import { getLocationConsent } from '@/server/modules/driver/driver.service';
import { ActionButton } from '@/components/ActionButton';
import { PageHeader } from '@/components/ui';
import { formatSeoul } from '@/server/lib/clock';

export default async function LocationConsentPage() {
  const { actor } = await requirePageUser(['ROLE_DRIVER', 'ROLE_INSTALLER']);
  const c = await getLocationConsent(actor);
  return (
    <>
      <PageHeader title="위치 공유 설정" subtitle={`현재 모드: ${c.mode} (off / mock / live)`} />
      <section className="card space-y-2 text-sm">
        <p>
          상태: <b data-testid="consent-state">{c.active ? '동의함' : '미동의'}</b>
          {c.consentedAt && <span className="text-slate-500"> · {formatSeoul(c.consentedAt)}</span>}
        </p>
        <ul className="list-inside list-disc text-xs text-slate-600">
          <li>목적: 배송 당일 고객 도착 안내 및 운영 관제 (업무 시간 중에만)</li>
          <li>보관 기간: {c.retentionDays}일 후 자동 삭제 (설정값)</li>
          <li>mock 모드에서는 위치를 저장하지 않으며, live 모드는 법률 검토 전까지 사용하지 않습니다.</li>
          <li>언제든 철회할 수 있으며 철회해도 업무 배정에 불이익이 없도록 운영해야 합니다.</li>
        </ul>
        <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-800">
          위치정보법상 사업자 신고/동의 문구/고지 방식은 사업 개시 전 전문가 검토가 필요합니다 (ADR-005, legal-ops-checklist). 본 화면의 문구는 초안입니다.
        </p>
        {c.mode !== 'off' && (
          <div className="flex gap-2">
            {c.active ? (
              <ActionButton endpoint="/api/driver/location-consent" body={{ consent: false }} label="동의 철회" className="btn-danger" />
            ) : (
              <ActionButton endpoint="/api/driver/location-consent" body={{ consent: true }} label="위치 공유 동의" className="btn-primary" />
            )}
          </div>
        )}
      </section>
    </>
  );
}
