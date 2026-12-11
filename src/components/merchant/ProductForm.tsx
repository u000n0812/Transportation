'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, errorText } from '../client-api';

const INIT = {
  merchantSku: '',
  productName: '',
  category: 'FURNITURE',
  widthCm: 100,
  depthCm: 60,
  heightCm: 80,
  weightKg: 30,
  packageCount: 1,
  fragile: false,
  requiresInstallation: false,
  requiredWorkers: 1,
  vehicleClass: 'TRUCK_1T',
  capacityUnits: 2,
  handlingMinutes: 15,
  installMinutes: 0,
};

export function ProductForm() {
  const router = useRouter();
  const [f, setF] = useState(INIT);
  const [err, setErr] = useState<string | null>(null);
  const num = (k: keyof typeof INIT) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: Number(e.target.value) });
  const field = (k: keyof typeof INIT, label: string) => (
    <div>
      <label className="label" htmlFor={k}>
        {label}
      </label>
      <input id={k} className="input" type="number" value={f[k] as number} onChange={num(k)} />
    </div>
  );
  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        const r = await api('/api/merchant/products', { body: f });
        if (!r.ok) return setErr(errorText(r));
        setF(INIT);
        router.refresh();
      }}
    >
      <h2 className="font-semibold">상품 마스터 등록</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div>
          <label className="label" htmlFor="sku">
            SKU *
          </label>
          <input id="sku" className="input" required value={f.merchantSku} onChange={(e) => setF({ ...f, merchantSku: e.target.value })} />
        </div>
        <div className="col-span-1 sm:col-span-2">
          <label className="label" htmlFor="pname">
            상품명 *
          </label>
          <input id="pname" className="input" required value={f.productName} onChange={(e) => setF({ ...f, productName: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="cat">
            분류
          </label>
          <select id="cat" className="input" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="FURNITURE">가구</option>
            <option value="MATTRESS">매트리스</option>
            <option value="APPLIANCE">가전</option>
            <option value="FITNESS">운동기구</option>
            <option value="OFFICE">사무가구</option>
            <option value="OTHER">기타</option>
          </select>
        </div>
        {field('widthCm', '가로(cm)')}
        {field('depthCm', '세로(cm)')}
        {field('heightCm', '높이(cm)')}
        {field('weightKg', '무게(kg)')}
        {field('packageCount', '포장 수')}
        {field('requiredWorkers', '필요 인원')}
        {field('capacityUnits', '배송 용량 단위')}
        {field('handlingMinutes', '하역 시간(분)')}
        {field('installMinutes', '설치 시간(분)')}
        <div>
          <label className="label" htmlFor="vc">
            최소 차량
          </label>
          <select id="vc" className="input" value={f.vehicleClass} onChange={(e) => setF({ ...f, vehicleClass: e.target.value })}>
            <option value="VAN">VAN</option>
            <option value="TRUCK_1T">1톤</option>
            <option value="TRUCK_2_5T">2.5톤</option>
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.fragile} onChange={(e) => setF({ ...f, fragile: e.target.checked })} /> 파손 주의
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.requiresInstallation} onChange={(e) => setF({ ...f, requiresInstallation: e.target.checked })} /> 설치 필요
        </label>
      </div>
      <p className="text-xs text-slate-500">배송 용량 단위는 매트리스 퀸=2, 3인 소파=4 등 운영 기준표(설정 capacity_unit_guide, SAMPLE)를 참고하세요.</p>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      <button className="btn-primary">등록</button>
    </form>
  );
}
