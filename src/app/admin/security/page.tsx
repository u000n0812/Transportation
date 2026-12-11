import { requirePageUser } from '@/server/auth/page';
import { getMfaStatus } from '@/server/auth/admin-security';
import { env } from '@/server/config/env';
import { PageHeader } from '@/components/ui';
import { MfaSetup } from '@/components/admin/MfaSetup';

export default async function SecurityPage() {
  const { user } = await requirePageUser(['ROLE_ADMIN']);
  const mfa = await getMfaStatus(user.id);
  const allow = env()
    .ADMIN_IP_ALLOWLIST.split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  return (
    <>
      <PageHeader title="Security" subtitle="관리 콘솔 접근 통제: 2단계 인증 + IP 허용 목록" />
      <div className="space-y-3">
        <MfaSetup enabled={mfa.enabled} required={mfa.required} />
        <section className="card text-sm">
          <h2 className="font-semibold">관리자 IP 허용 목록</h2>
          <p className="mt-1">{allow.length ? allow.join(', ') : '제한 없음 (ADMIN_IP_ALLOWLIST 미설정)'}</p>
          <p className="mt-1 text-xs text-slate-500">환경변수 ADMIN_IP_ALLOWLIST 로 설정합니다 (정확한 IP 또는 IPv4 CIDR). x-forwarded-for 를 덮어쓰는 신뢰 가능한 프록시 뒤에서만 유효합니다.</p>
        </section>
      </div>
    </>
  );
}
