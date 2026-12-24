'use client';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; details?: unknown } };

/** 클라이언트 → API 호출. 항상 일관된 결과 형식을 반환한다 */
export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: opts.method ?? (opts.body ? 'POST' : 'GET'),
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    return (await res.json()) as ApiResult<T>;
  } catch {
    return { ok: false, error: { code: 'NETWORK', message: '네트워크 오류가 발생했습니다.' } };
  }
}

export function errorText(r: ApiResult<unknown>): string {
  if (r.ok) return '';
  const d = r.error.details as { violations?: string[] } | Array<{ path: string; message: string }> | undefined;
  if (Array.isArray(d)) return `${r.error.message} (${d.map((x) => `${x.path}: ${x.message}`).join(', ')})`;
  if (d && 'violations' in d && d.violations?.length) return `${r.error.message} — ${d.violations.join(', ')}`;
  return r.error.message;
}

/** 사진 업로드. 고객은 예약 링크 토큰으로 클레임 사진만 올릴 수 있다 */
export async function uploadPhoto(file: File, purpose: string, shipmentId: string, token?: string): Promise<ApiResult<{ id: string }>> {
  const fd = new FormData();
  fd.set('file', file);
  fd.set('purpose', purpose);
  fd.set('shipmentId', shipmentId);
  if (token) fd.set('token', token);
  const res = await fetch('/api/files', { method: 'POST', body: fd });
  return (await res.json()) as ApiResult<{ id: string }>;
}
