'use client';

import { useState } from 'react';
import { api, errorText } from '../client-api';

type Product = { sku: string; name: string; units: number };
type Created = { shipmentCode: string; bookingUrl: string; shipmentId: string };
type CsvResult = { merchantOrderNo: string; ok: boolean; shipmentCode?: string; bookingUrl?: string; error?: string };

export function OrderForm({ products }: { products: Product[] }) {
  const [items, setItems] = useState([{ merchantSku: products[0]?.sku ?? '', quantity: 1 }]);
  const [f, setF] = useState({ merchantOrderNo: '', customerName: '', customerPhone: '', roadAddress: '', detailAddress: '', postalCode: '', inboundEta: '', inboundEtaConfidence: 'MEDIUM', requestedDate: '', specialNotes: '' });
  const [result, setResult] = useState<Created | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });

  return (
    <form
      className="card space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setErr(null);
        setResult(null);
        const r = await api<Created>('/api/merchant/orders', {
          body: {
            merchantOrderNo: f.merchantOrderNo,
            customerName: f.customerName,
            customerPhone: f.customerPhone,
            items,
            destination: f.roadAddress ? { roadAddress: f.roadAddress, detailAddress: f.detailAddress || null, postalCode: f.postalCode || null } : null,
            inboundEta: f.inboundEta || null,
            inboundEtaConfidence: f.inboundEta ? f.inboundEtaConfidence : null,
            requestedDate: f.requestedDate || null,
            specialNotes: f.specialNotes || null,
          },
        });
        setBusy(false);
        if (!r.ok) return setErr(errorText(r));
        setResult(r.data);
      }}
    >
      <h2 className="font-semibold">주문 단건 등록</h2>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="ono">
            주문번호 *
          </label>
          <input id="ono" className="input" required value={f.merchantOrderNo} onChange={set('merchantOrderNo')} />
        </div>
        <div>
          <label className="label" htmlFor="cname">
            고객명 *
          </label>
          <input id="cname" className="input" required value={f.customerName} onChange={set('customerName')} />
        </div>
        <div>
          <label className="label" htmlFor="cphone">
            고객 연락처 *
          </label>
          <input id="cphone" className="input" required inputMode="tel" value={f.customerPhone} onChange={set('customerPhone')} placeholder="010-0000-0000" />
        </div>
      </div>
      <fieldset className="space-y-2">
        <legend className="label">상품 *</legend>
        {items.map((it, i) => (
          <div key={i} className="flex gap-2">
            <select
              aria-label={`상품 ${i + 1}`}
              className="input min-w-0"
              value={it.merchantSku}
              onChange={(e) => setItems(items.map((x, k) => (k === i ? { ...x, merchantSku: e.target.value } : x)))}
            >
              {products.map((p) => (
                <option key={p.sku} value={p.sku}>
                  {p.sku} · {p.name} ({p.units}U)
                </option>
              ))}
            </select>
            <input
              aria-label={`수량 ${i + 1}`}
              className="input w-20"
              type="number"
              min={1}
              max={20}
              value={it.quantity}
              onChange={(e) => setItems(items.map((x, k) => (k === i ? { ...x, quantity: Number(e.target.value) } : x)))}
            />
            {items.length > 1 && (
              <button type="button" className="btn-secondary btn-sm" onClick={() => setItems(items.filter((_, k) => k !== i))}>
                삭제
              </button>
            )}
          </div>
        ))}
        <button type="button" className="btn-secondary btn-sm" onClick={() => setItems([...items, { merchantSku: products[0]?.sku ?? '', quantity: 1 }])}>
          + 품목 추가
        </button>
      </fieldset>
      <div className="grid gap-2 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="label" htmlFor="road">
            배송지 도로명 주소 (선택, 고객이 링크에서 입력 가능)
          </label>
          <input id="road" className="input" value={f.roadAddress} onChange={set('roadAddress')} placeholder="부산광역시 해운대구 …" />
        </div>
        <div>
          <label className="label" htmlFor="daddr">
            상세 주소
          </label>
          <input id="daddr" className="input" value={f.detailAddress} onChange={set('detailAddress')} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="eta">
            부산 거점 입고예정일
          </label>
          <input id="eta" className="input" type="date" value={f.inboundEta} onChange={set('inboundEta')} />
        </div>
        <div>
          <label className="label" htmlFor="conf">
            ETA 신뢰도
          </label>
          <select id="conf" className="input" value={f.inboundEtaConfidence} onChange={set('inboundEtaConfidence')}>
            <option value="HIGH">HIGH (출고 완료·운송장 확인)</option>
            <option value="MEDIUM">MEDIUM (출고 예정 확정)</option>
            <option value="LOW">LOW (미확정)</option>
          </select>
        </div>
        <div>
          <label className="label" htmlFor="req">
            고객 희망일 (참고)
          </label>
          <input id="req" className="input" type="date" value={f.requestedDate} onChange={set('requestedDate')} />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="notes">
          특이사항
        </label>
        <textarea id="notes" className="input" rows={2} value={f.specialNotes} onChange={set('specialNotes')} />
      </div>
      <p className="text-xs text-slate-500">
        고객 연락처·주소는 배송 수행 목적으로만 전달받습니다. 판매업체→배송업체 개인정보 제공/처리위탁의 법적 근거는 사업 개시 전 검토가 필요합니다 (docs/legal-ops-checklist.md).
      </p>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      {result && (
        <div className="rounded-lg bg-emerald-50 p-3 text-sm" data-testid="order-created">
          <p>
            배송번호 <b data-testid="created-shipment-code">{result.shipmentCode}</b> 생성 완료.
          </p>
          <p className="mt-1 break-all">
            고객 예약 링크:{' '}
            <a className="text-brand-700 underline" href={result.bookingUrl} data-testid="booking-url">
              {result.bookingUrl}
            </a>
          </p>
          <p className="mt-1 text-xs text-slate-500">링크는 이 화면에서만 확인 가능합니다(서버에는 해시만 저장). 분실 시 배송 상세에서 재발급하세요.</p>
        </div>
      )}
      <button className="btn-primary" disabled={busy || !products.length} data-testid="order-submit">
        주문 등록
      </button>
    </form>
  );
}

export function CsvUpload({ columns }: { columns: readonly string[] }) {
  const [text, setText] = useState('');
  const [results, setResults] = useState<CsvResult[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="card space-y-3">
      <h2 className="font-semibold">CSV 일괄 업로드</h2>
      <p className="text-xs text-slate-500">
        컬럼: <code className="break-all">{columns.join(',')}</code> · 같은 주문번호의 여러 행은 한 주문으로 묶입니다 · 최대 500행
      </p>
      <input
        type="file"
        accept=".csv,text/csv"
        aria-label="CSV 파일 선택"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file) setText(await file.text());
        }}
      />
      <textarea className="input font-mono text-xs" rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={columns.join(',')} aria-label="CSV 내용" />
      <button
        className="btn-secondary"
        disabled={!text.trim()}
        onClick={async () => {
          setErr(null);
          const r = await api<CsvResult[]>('/api/merchant/orders/import', { body: { csv: text } });
          if (!r.ok) return setErr(errorText(r));
          setResults(r.data);
        }}
      >
        업로드
      </button>
      {err && (
        <p role="alert" className="text-sm text-rose-600">
          {err}
        </p>
      )}
      {results && (
        <table className="table">
          <thead>
            <tr>
              <th>주문번호</th>
              <th>결과</th>
              <th>예약 링크 / 오류</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.merchantOrderNo}>
                <td>{r.merchantOrderNo}</td>
                <td>{r.ok ? `성공 ${r.shipmentCode}` : '실패'}</td>
                <td className="break-all text-xs">{r.ok ? r.bookingUrl : <span className="text-rose-600">{r.error}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
