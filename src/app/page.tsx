import Link from 'next/link';
import { redirect } from 'next/navigation';
import { currentUser } from '@/server/auth/page';
import { ROLE_HOME } from '@/server/auth/rbac';

export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await currentUser();
  if (user) redirect(ROLE_HOME[user.role]);
  return (
    <main className="mx-auto max-w-xl px-4 py-12">
      <h1 className="text-2xl font-bold">BigSlot</h1>
      <p className="mt-1 text-slate-600">부산 대형물품(가구·매트리스) 예약배송 플랫폼 — MVP</p>
      <div className="card mt-6 space-y-2 text-sm">
        <p>고객은 판매업체가 보낸 <b>예약 링크</b>로 배송일·시간대를 선택합니다.</p>
        <p>판매업체·기사·운영자는 로그인 후 이용합니다.</p>
        <div className="flex gap-2 pt-2">
          <Link href="/schedule" className="btn-secondary">
            배송 가능 일정 보기
          </Link>
          <Link href="/login" className="btn-primary">
            로그인
          </Link>
        </div>
      </div>
    </main>
  );
}
