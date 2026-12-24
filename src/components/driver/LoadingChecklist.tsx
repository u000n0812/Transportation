'use client';

import { useState } from 'react';
import { ActionButton } from '../ActionButton';

/** 상차 확인: 라벨(배송번호)과 상품을 하나씩 대조해야 출발할 수 있다. 서버도 같은 목록을 다시 검사한다 */
export function LoadingChecklist({ routeId, items }: { routeId: string; items: Array<{ shipmentId: string; code: string; items: string[] }> }) {
  const [ok, setOk] = useState<string[]>([]);
  const all = items.every((i) => ok.includes(i.shipmentId));
  return (
    <div className="space-y-2" data-testid="loading-checklist">
      {items.length > 0 && <p className="text-sm font-semibold">상차 확인: 라벨 번호와 상품을 대조해 체크하세요</p>}
      {items.map((i) => (
        <label key={i.shipmentId} className="flex items-start gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
          <input type="checkbox" className="mt-1" checked={ok.includes(i.shipmentId)} onChange={(e) => setOk((v) => (e.target.checked ? [...v, i.shipmentId] : v.filter((x) => x !== i.shipmentId)))} />
          <span>
            <b className="font-mono">{i.code}</b>
            <br />
            {i.items.join(', ')}
          </span>
        </label>
      ))}
      {all ? (
        <ActionButton endpoint={`/api/driver/routes/${routeId}/start`} body={{ loadedShipmentIds: ok }} label="상차 완료 · 배송 시작" className="btn-primary w-full" confirm="상차를 마치고 배송을 시작할까요? 시작 후에는 자동 재배치되지 않습니다." />
      ) : (
        <p className="text-xs text-slate-500">모두 체크하면 배송을 시작할 수 있습니다. 상품이 없거나 다르면 문의 메뉴로 바로 알려 주세요.</p>
      )}
    </div>
  );
}
