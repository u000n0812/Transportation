import { AppShell } from '@/components/AppShell';
import { requirePageUser } from '@/server/auth/page';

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
  ['/admin/support', 'Support'],
  ['/admin/exceptions', 'Exceptions'],
  ['/admin/pricing', 'Pricing'],
  ['/admin/fees', 'Driver Fees'],
  ['/admin/capacity', 'Capacity'],
  ['/admin/kpis', 'KPI'],
  ['/admin/audit', 'Audit Logs'],
  ['/admin/settings', 'Settings'],
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePageUser(['ROLE_ADMIN']);
  return (
    <AppShell user={user} nav={NAV}>
      {children}
    </AppShell>
  );
}
