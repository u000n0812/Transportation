import { AppShell } from '@/components/AppShell';
import { requirePageUser } from '@/server/auth/page';
import { mfaEnrollmentRequired } from '@/server/auth/admin-security';
import { MfaSetup } from '@/components/admin/MfaSetup';

export const dynamic = 'force-dynamic';

const NAV: Array<[string, string]> = [
  ['/admin', 'Dashboard'],
  ['/admin/orders', 'Orders'],
  ['/admin/shipments', 'Shipments'],
  ['/admin/inbound', 'Inbound'],
  ['/admin/inventory', 'Inventory'],
  ['/admin/bookings', 'Bookings'],
  ['/admin/calendar', 'Calendar'],
  ['/admin/dispatch', 'Dispatch'],
  ['/admin/routes', 'Routes'],
  ['/admin/drivers', 'Drivers'],
  ['/admin/vehicles', 'Vehicles'],
  ['/admin/merchants', 'Merchants'],
  ['/admin/claims', 'Claims'],
  ['/admin/returns', 'Returns'],
  ['/admin/settlements', 'Settlements'],
  ['/admin/exceptions', 'Exceptions'],
  ['/admin/pricing', 'Pricing'],
  ['/admin/capacity', 'Capacity'],
  ['/admin/kpis', 'KPI'],
  ['/admin/audit', 'Audit Logs'],
  ['/admin/settings', 'Settings'],
  ['/admin/security', 'Security'],
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePageUser(['ROLE_ADMIN']);
  return (
    <AppShell user={user} nav={NAV}>
      {mfaEnrollmentRequired(user.role, user.mfaEnrolled) ? (
        <div className="space-y-3">
          <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">
            이 환경은 관리자 2단계 인증이 필수입니다. 등록을 마쳐야 관리 기능을 사용할 수 있습니다.
          </p>
          <MfaSetup enabled={false} required />
        </div>
      ) : (
        children
      )}
    </AppShell>
  );
}
