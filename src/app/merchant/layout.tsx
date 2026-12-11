import { AppShell } from '@/components/AppShell';
import { requirePageUser } from '@/server/auth/page';

export const dynamic = 'force-dynamic';

const NAV: Array<[string, string]> = [
  ['/merchant', '대시보드'],
  ['/merchant/orders', '주문/배송'],
  ['/merchant/orders/new', '주문 등록'],
  ['/merchant/products', '상품'],
  ['/merchant/claims', '클레임'],
  ['/merchant/settlements', '월별 정산'],
  ['/merchant/export', '정산 export'],
];

export default async function MerchantLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  return (
    <AppShell user={user} nav={NAV}>
      {children}
    </AppShell>
  );
}
