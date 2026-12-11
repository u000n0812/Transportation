import { getAllSettings } from '@/server/modules/settings/settings.service';
import { SETTING_DESCRIPTIONS, SETTING_KEYS } from '@/server/config/defaults';
import { listPrivacyRequests, listRetentionPolicies } from '@/server/modules/privacy/privacy.service';
import { PageHeader, SampleNotice } from '@/components/ui';
import { JsonSettingEditor } from '@/components/admin/AdminWidgets';
import { ActionButton } from '@/components/ActionButton';
import { env } from '@/server/config/env';
import { formatSeoul } from '@/server/lib/clock';

export default async function SettingsPage() {
  const settings = await getAllSettings();
  const reqs = await listPrivacyRequests();
  const retention = await listRetentionPolicies();
  const e = env();
  return (
    <>
      <PageHeader title="Settings" subtitle="운영 설정 (SystemSetting). 저장 시 감사 로그가 남습니다." />
      <SampleNotice>기본값은 모두 SAMPLE(가정값)입니다. 실증 결과에 따라 조정하세요.</SampleNotice>
      <section className="card mb-4 text-sm">
        <h2 className="mb-1 font-semibold">Provider 모드 (환경변수)</h2>
        <p>
          APP_ENV={e.APP_ENV} · MAP={e.MAP_PROVIDER} · PAYMENT={e.PAYMENT_PROVIDER} · NOTIFICATION={e.NOTIFICATION_PROVIDER} · STORAGE={e.STORAGE_PROVIDER} · ROUTING={e.ROUTING_PROVIDER} · LOCATION={e.LOCATION_TRACKING_MODE}
        </p>
      </section>
      <div className="grid gap-3 lg:grid-cols-2">
        {SETTING_KEYS.map((k) => (
          <JsonSettingEditor key={k} settingKey={k} value={settings[k]} description={SETTING_DESCRIPTIONS[k]} />
        ))}
      </div>
      <section className="card mt-4">
        <h2 className="mb-2 font-semibold">개인정보 보관 정책</h2>
        <table className="table text-sm">
          <thead>
            <tr>
              <th>데이터</th>
              <th>보관(일)</th>
              <th>처리</th>
              <th>근거/메모</th>
            </tr>
          </thead>
          <tbody>
            {retention.map((r) => (
              <tr key={r.id}>
                <td>{r.dataCategory}</td>
                <td>{r.retentionDays}</td>
                <td>{r.action}</td>
                <td className="text-xs">{r.legalBasisNote}{r.needsLegalReview ? ' (법률 검토 필요)' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card mt-4">
        <h2 className="mb-2 font-semibold">개인정보 삭제 요청</h2>
        <ul className="space-y-1 text-sm">
          {reqs.length === 0 && <li className="text-slate-500">요청 없음</li>}
          {reqs.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2">
              {formatSeoul(r.requestedAt)} · 고객 {r.customerId.slice(0, 8)} · {r.status} {r.holdReason ? `· ${r.holdReason}` : ''}
              {['REQUESTED', 'ON_HOLD'].includes(r.status) && <ActionButton endpoint="/api/admin/privacy" body={{ action: 'process', requestId: r.id }} label="처리 (익명화)" />}
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-slate-500">진행 중 배송/분쟁이 있으면 보류(ON_HOLD)되며, 물리 삭제 대신 익명화합니다. 법정 보관 의무는 전문가 검토가 필요합니다.</p>
      </section>
    </>
  );
}
