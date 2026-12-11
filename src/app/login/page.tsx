import { LoginForm } from './LoginForm';

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const { reason } = await searchParams;
  const dev = process.env.APP_ENV !== 'production';
  return (
    <main className="mx-auto max-w-sm px-4 py-12">
      <h1 className="text-xl font-bold">로그인</h1>
      <p className="mb-4 text-sm text-slate-500">BigSlot 운영/판매사/기사/고객 계정</p>
      {reason === 'ip' && (
        <p role="alert" className="mb-3 rounded-md bg-rose-50 p-2 text-sm text-rose-700">
          허용되지 않은 네트워크에서의 관리자 접근입니다. 사내망/VPN 에서 다시 시도하세요.
        </p>
      )}
      <LoginForm />
      {dev && (
        <div className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          <p className="font-semibold">개발 환경 데모 계정 (실서비스 계정 아님)</p>
          <ul className="mt-1 list-inside list-disc">
            <li>admin@example.test</li>
            <li>merchant@example.test</li>
            <li>driver@example.test</li>
            <li>customer@example.test</li>
          </ul>
          <p className="mt-1">비밀번호: .env 의 DEMO_PASSWORD</p>
        </div>
      )}
    </main>
  );
}
