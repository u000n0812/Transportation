'use client';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-center">
      <h1 className="text-lg font-bold">요청을 처리할 수 없습니다</h1>
      <p className="mt-2 text-sm text-slate-600">권한이 없거나 데이터를 찾을 수 없습니다. {error.digest ? `(오류 ID: ${error.digest})` : ''}</p>
      <button className="btn-secondary mt-4" onClick={reset}>
        다시 시도
      </button>
    </main>
  );
}
