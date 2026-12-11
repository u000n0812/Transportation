import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-4 py-16 text-center">
      <h1 className="text-lg font-bold">페이지를 찾을 수 없습니다</h1>
      <Link href="/" className="btn-secondary mt-4 inline-block">
        처음으로
      </Link>
    </main>
  );
}
