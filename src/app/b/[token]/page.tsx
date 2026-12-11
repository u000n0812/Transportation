import { BookingFlow } from '@/components/customer/BookingFlow';

export const dynamic = 'force-dynamic';

/** 고객 예약 링크 진입 (로그인 불필요). 토큰은 서버에서 해시로만 비교한다 */
export default async function BookingLinkPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <main className="mx-auto max-w-xl px-3 py-4">
      <header className="mb-3">
        <p className="text-sm font-bold text-brand-700">BigSlot 부산 대형물품 예약배송</p>
        <h1 className="text-xl font-bold">배송 날짜 예약</h1>
      </header>
      <BookingFlow access={{ token }} initialOpen />
      <footer className="mt-6 text-center text-xs text-slate-400">개발/시연용 MVP · 가격은 SAMPLE(가정값)입니다</footer>
    </main>
  );
}
