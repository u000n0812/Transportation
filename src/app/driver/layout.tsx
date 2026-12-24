import { AppShell } from '@/components/AppShell';
import { requirePageUser } from '@/server/auth/page';

export const dynamic = 'force-dynamic';

export default async function DriverLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePageUser(['ROLE_DRIVER', 'ROLE_INSTALLER']);
  return (
    <AppShell
      user={user}
      nav={[
        ['/driver', '오늘 배송'],
        ['/driver/board', '운행 일정 보드'],
        ['/driver/support', '문의'],
        ['/driver/location', '위치 공유 설정'],
      ]}
    >
      <div className="mx-auto max-w-xl">{children}</div>
    </AppShell>
  );
}
