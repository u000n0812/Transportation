import Link from 'next/link';
import { getPublicAvailability } from '@/server/modules/booking/public-availability';
import { seoulDate } from '@/server/lib/clock';
import { evaluateDesiredDate } from '@/shared/desired-date';
import { ESTIMATE_ITEMS, publicEstimate } from '@/server/modules/pricing/public-estimate';

export const dynamic = 'force-dynamic';
export const metadata = { title: '배송 가능 일정 | BigSlot' };

const STATUS = { OPEN: ['가능', 'text-emerald-700 bg-emerald-50'], LOW: ['잔여 적음', 'text-amber-700 bg-amber-50'], FULL: ['마감', 'text-slate-400 bg-slate-50'] } as const;
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const label = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}(${WD[new Date(`${d}T00:00:00Z`).getUTCDay()]})`;

/**
 * 공개 배송 일정 (로그인 불필요): 가구를 사기 전에도 우리 동네에 언제 받을 수 있는지 확인.
 * 고객 정보·예약 건수·잔여 수치는 노출하지 않는다.
 */
export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ district?: string; want?: string; item?: string; floor?: string; lift?: string }> }) {
  const sp = await searchParams;
  const data = await getPublicAvailability(sp.district ?? null);
  const want = sp.want && /^\d{4}-\d{2}-\d{2}$/.test(sp.want) ? sp.want : null;
  const check =
    want && data.district
      ? evaluateDesiredDate({ desired: want, today: seoulDate(), earliestDate: data.from, horizonEnd: data.to, dates: data.days.map((d) => ({ date: d.date, fits: d.windows.some((w) => w.status !== 'FULL') })) })
      : null;
  const floor = Math.min(80, Math.max(1, Number(sp.floor) || 1));
  const lift = sp.lift !== 'no';
  const est = data.district && sp.item ? await publicEstimate({ district: data.district, itemKey: sp.item, floor, hasElevator: lift, date: want }) : null;
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-6">
      <header>
        <Link href="/" className="text-sm text-brand-700">
          BigSlot
        </Link>
        <h1 className="text-xl font-bold">대형 가구 배송 가능 일정</h1>
        <p className="text-sm text-slate-600">받고 싶은 날을 먼저 확인하세요. 실제 차량·기사 근무와 남은 배송 용량 기준입니다.</p>
      </header>

      <form className="card space-y-2" data-testid="schedule-form">
        <label className="label" htmlFor="district">
          받으실 지역 (부산 시범 운영 구)
        </label>
        <select id="district" name="district" className="input" defaultValue={data.district ?? ''}>
          <option value="">구 선택</option>
          {data.districts.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <label className="label" htmlFor="want">
          희망 수령일 (선택)
        </label>
        <input id="want" name="want" type="date" className="input" min={data.from} defaultValue={want ?? ''} />
        <label className="label" htmlFor="item">
          살 가구 (선택 — 배송비 미리 보기)
        </label>
        <select id="item" name="item" className="input" defaultValue={sp.item ?? ''}>
          <option value="">선택 안 함</option>
          {Object.entries(ESTIMATE_ITEMS).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="floor">
              층수
            </label>
            <input id="floor" name="floor" type="number" min={1} max={80} className="input" defaultValue={floor} />
          </div>
          <div>
            <label className="label" htmlFor="lift">
              엘리베이터
            </label>
            <select id="lift" name="lift" className="input" defaultValue={lift ? 'yes' : 'no'}>
              <option value="yes">있음</option>
              <option value="no">없음</option>
            </select>
          </div>
        </div>
        <button className="btn-primary w-full">일정·배송비 보기</button>
      </form>

      {check && (
        <section className={`card text-sm ${check.status === 'AVAILABLE' ? 'border-emerald-300 bg-emerald-50' : 'border-amber-300 bg-amber-50'}`} role="status" data-testid="desired-result">
          <p className="font-semibold">
            {label(want!)} · {check.message}
          </p>
          {check.alternatives.length > 0 && <p className="mt-1">가까운 가능일: {check.alternatives.map(label).join(', ')}</p>}
        </section>
      )}

      {est && (
        <section className="card space-y-1 text-sm" data-testid="public-estimate">
          <h2 className="font-semibold">
            예상 배송비 {est.fromKrw.toLocaleString('ko-KR')}원{est.toKrw > est.fromKrw ? ` ~ ${est.toKrw.toLocaleString('ko-KR')}원` : ''}
          </h2>
          <ul className="text-slate-600">
            {est.lines.map((l) => (
              <li key={l.label} className="flex justify-between">
                <span>{l.label}</span>
                <span>{l.amountKrw.toLocaleString('ko-KR')}원</span>
              </li>
            ))}
          </ul>
          <p>단순 변심 반품비: {est.returnFeeKrw.toLocaleString('ko-KR')}원 · 하자·오배송·파손: 0원</p>
          <p className="text-xs text-slate-500">가정값(SAMPLE) 가격표로 계산했습니다. {est.note} 정확한 금액은 주문 후 예약 링크에서 결제 전에 확정됩니다.</p>
        </section>
      )}

      {data.district && (
        <section className="card space-y-2" data-testid="public-calendar">
          <h2 className="font-semibold">
            {data.district} ({data.zoneName}) · {label(data.from)} ~ {label(data.to)}
          </h2>
          {data.days.length === 0 && <p className="text-sm text-slate-500">공개된 일정이 없습니다.</p>}
          <ul className="divide-y divide-slate-100">
            {data.days.map((d) => (
              <li key={d.date} className={`flex items-center gap-2 py-2 ${d.date === want ? 'rounded bg-brand-50 px-1' : ''}`} data-testid={`day-${d.date}`}>
                <span className="w-16 shrink-0 text-sm font-semibold">{label(d.date)}</span>
                <span className="flex flex-wrap gap-1">
                  {d.windows.map((w) => (
                    <span key={w.windowStart} className={`rounded px-1.5 py-0.5 text-xs ${STATUS[w.status][1]}`}>
                      {w.windowStart}~{w.windowEnd} {STATUS[w.status][0]}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="text-xs text-slate-500">
        <p>· 주문 후 판매처가 보내는 예약 링크에서 날짜·시간대를 직접 확정합니다. 확정 전까지 일정은 바뀔 수 있습니다.</p>
        <p>· 상품이 부산 거점에 입고·검수된 뒤 {data.bufferDays}일 이후부터 예약할 수 있어, 상품마다 가장 이른 날짜는 다를 수 있습니다.</p>
      </section>
    </main>
  );
}
