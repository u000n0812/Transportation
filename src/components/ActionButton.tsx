'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { api, errorText } from './client-api';

/** API 호출 후 화면 새로고침하는 범용 버튼 */
export function ActionButton({
  endpoint,
  body,
  method = 'POST',
  label,
  confirm,
  className = 'btn-secondary btn-sm',
  onDone,
}: {
  endpoint: string;
  body?: unknown;
  method?: string;
  label: string;
  confirm?: string;
  className?: string;
  onDone?: (data: unknown) => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        className={className}
        disabled={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          setErr(null);
          start(async () => {
            const r = await api(endpoint, { method, body: body ?? {} });
            if (!r.ok) setErr(errorText(r));
            else {
              onDone?.(r.data);
              router.refresh();
            }
          });
        }}
      >
        {pending ? '처리 중…' : label}
      </button>
      {err && (
        <span role="alert" className="mt-1 max-w-xs text-xs text-rose-600">
          {err}
        </span>
      )}
    </span>
  );
}
