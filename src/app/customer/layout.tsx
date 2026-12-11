import { AppShell } from '@/components/AppShell';
import { requirePageUser } from '@/server/auth/page';

export const dynamic = 'force-dynamic';

export default async function CustomerLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePageUser(['ROLE_CUSTOMER']);
  return (
    <AppShell user={user} nav={[['/customer', '내 배송']]}>
      <div className="mx-auto max-w-xl">{children}</div>
    </AppShell>
  );
}
