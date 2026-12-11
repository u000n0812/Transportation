import { getKpis } from '@/server/modules/kpi/kpi.service';
import { getSetting } from '@/server/modules/settings/settings.service';
import { addDays, seoulDate } from '@/server/lib/clock';
import { PageHeader, SampleNotice, Stat, krw, num, pct } from '@/components/ui';

export default async function KpiPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const sp = await searchParams;
  const ok = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const from = ok(sp.from) ?? addDays(seoulDate(), -30);
  const to = ok(sp.to) ?? addDays(seoulDate(), 14);
  const k = await getKpis(from, to);
  const ue = await getSetting('unit_economics');
  const e = k.economics;
  const maxFunnel = Math.max(1, ...k.funnel.map((f) => f.shipments));
  return (
    <>
      <PageHeader title="KPI · 가설 검증" subtitle={`${from} ~ ${to}`} />
      <SampleNotice>시드/모의 데이터 기반 수치입니다. 실제 시장·운영 지표로 해석하지 마세요. 비용 변수는 Settings &gt; unit_economics (SAMPLE) 에서 수정합니다.</SampleNotice>
      <form className="mb-3 flex gap-2">
        <input type="date" name="from" defaultValue={from} className="input max-w-44" aria-label="시작일" />
        <input type="date" name="to" defaultValue={to} className="input max-w-44" aria-label="종료일" />
        <button className="btn-secondary">조회</button>
      </form>

      <h2 className="mb-2 mt-4 font-semibold">서비스 품질</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="시간대 준수율" value={pct(k.service.onTimeRate)} />
        <Stat label="1회 배송 성공률" value={pct(k.service.firstAttemptSuccessRate)} />
        <Stat label="재배송률" value={pct(k.service.redeliveryRate)} />
        <Stat label="출입/접근 문제 실패율" value={pct(k.service.accessFailureRate)} />
        <Stat label="평균 ETA 오차" value={`${num(k.service.avgEtaErrorMin)}분`} />
        <Stat label="파손 클레임률" value={pct(k.service.damageClaimRate, 1)} />
        <Stat label="예약 취소율" value={pct(k.bookings.cancelRate)} />
        <Stat label="예약 변경률" value={pct(k.bookings.rescheduleRate)} />
        <Stat label="NPS (응답 수)" value={k.nps.score ?? '-'} hint={`${k.nps.responses}건`} />
        <Stat label="배송 완료" value={k.delivered} />
        <Stat label="평균 보관일수" value={num(k.warehouse.avgStorageDays)} />
        <Stat label="거점 점유율" value={pct(k.warehouse.occupancy)} />
      </div>

      <h2 className="mb-2 mt-6 font-semibold">용량 · 배차</h2>
      <div className="grid gap-3 md:grid-cols-3">
        <div className="card">
          <h3 className="mb-1 text-sm font-semibold">시간대별 capacity 사용률</h3>
          <table className="table">
            <tbody>
              {k.slotByWindow.map((w) => (
                <tr key={w.window}>
                  <td>{w.window}</td>
                  <td>
                    {w.reserved}/{w.capacity}U
                  </td>
                  <td>{pct(w.utilization)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card">
          <h3 className="mb-1 text-sm font-semibold">차량 적재율</h3>
          <table className="table">
            <tbody>
              {k.vehicles.map((v) => (
                <tr key={v.vehicle}>
                  <td>{v.vehicle}</td>
                  <td>{pct(v.avgLoadFactor)}</td>
                  <td>{v.routes} routes</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="card text-sm">
          <h3 className="mb-1 font-semibold">경로</h3>
          <p>route 수 {k.routes.count}</p>
          <p>route 당 stop {num(k.routes.avgStopsPerRoute)}</p>
          <p>route 당 판매사 수 {num(k.routes.avgMerchantsPerRoute)}</p>
          <p>건당 주행거리 {num(k.routes.avgKmPerDelivery)}km (mock)</p>
          <h3 className="mb-1 mt-2 font-semibold">기사별</h3>
          {k.drivers.map((d) => (
            <p key={d.driver}>
              {d.driver}: {d.deliveries}건 완료 / {d.failed} 실패 / {d.routes} routes
            </p>
          ))}
        </div>
      </div>

      <h2 className="mb-2 mt-6 font-semibold">단위경제성 (SAMPLE 비용 변수)</h2>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="unit-economics">
        <Stat label="주문당 매출" value={krw(e.revenuePerOrderKrw)} />
        <Stat label="주문당 변동비" value={krw(e.variableCostPerOrderKrw)} />
        <Stat label="주문당 공헌이익" value={krw(e.contributionMarginPerOrderKrw)} tone={e.contributionMarginPerOrderKrw < 0 ? 'red' : undefined} />
        <Stat label="총 공헌이익" value={krw(e.contributionMarginKrw)} tone={e.contributionMarginKrw < 0 ? 'red' : undefined} />
        <Stat label="route 당 매출" value={krw(e.revenuePerRouteKrw)} />
        <Stat label="route 당 비용" value={krw(e.costPerRouteKrw)} />
        <Stat label="km 당 매출" value={krw(e.revenuePerKmKrw)} />
        <Stat label="고객 평균 결제" value={krw(Math.round(k.bookings.avgTotalKrw))} />
      </div>
      <details className="card mt-2 text-xs">
        <summary className="cursor-pointer">계산식 · 현재 비용 변수</summary>
        <p className="mt-1">주문 매출 = 고객 결제(배송/시간대/설치/추가작업/보관) + 판매사 보조금 + 판매사 수수료</p>
        <p>변동비 = route×(기사 시급×근무시간 + 차량 일비 + 통행료) + 보조인력 route×시급×근무시간 + km×유류비 + 주문×(창고 취급 + 알림 + 클레임 기대비용) + 보관 U·일×보관비 + 고객결제×PG 수수료율</p>
        <pre className="mt-1 overflow-x-auto">{JSON.stringify(ue, null, 2)}</pre>
      </details>

      <h2 className="mb-2 mt-6 font-semibold">퍼널 (shipment 단위)</h2>
      <div className="card space-y-1" data-testid="funnel">
        {k.funnel.map((f) => (
          <div key={f.step} className="flex items-center gap-2 text-sm">
            <span className="w-28 shrink-0">{f.label}</span>
            <div className="h-4 flex-1 rounded bg-slate-100">
              <div className="h-4 rounded bg-brand-500" style={{ width: `${(f.shipments / maxFunnel) * 100}%` }} />
            </div>
            <span className="w-10 text-right">{f.shipments}</span>
          </div>
        ))}
      </div>

      <h2 className="mb-2 mt-6 font-semibold">가설 검증 지표</h2>
      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3" data-testid="hypotheses">
        <div className="card text-sm">
          <h3 className="font-semibold">H1 시간대 지정 지불의향</h3>
          <p>저녁 시간대 예약 비중 {pct(k.hypotheses.H1_timeWindowPremium.eveningShare)}</p>
          <p>평균 예약 금액 {krw(Math.round(k.hypotheses.H1_timeWindowPremium.avgBookingTotalKrw))}</p>
          <p className="text-xs text-slate-500">{k.hypotheses.H1_timeWindowPremium.note}</p>
        </div>
        <div className="card text-sm">
          <h3 className="font-semibold">H2 다판매사 합배송 효율</h3>
          <p>route 당 stop {num(k.hypotheses.H2_consolidation.avgStopsPerRoute)}</p>
          <p>route 당 판매사 {num(k.hypotheses.H2_consolidation.avgMerchantsPerRoute)}</p>
        </div>
        <div className="card text-sm">
          <h3 className="font-semibold">H3 현장조건 사전수집 효과</h3>
          <p>출입/접근 문제 실패율 {pct(k.hypotheses.H3_siteConditions.accessFailureRate)}</p>
          <p className="text-xs text-slate-500">현장조건 입력 강제 vs 선택 A/B 비교 필요</p>
        </div>
        <div className="card text-sm">
          <h3 className="font-semibold">H4 판매사 도입</h3>
          <p>주문 등록 판매사 수 {k.hypotheses.H4_merchantAdoption.merchantsWithOrders}</p>
          {k.merchantMonthly.map((m) => (
            <p key={`${m.merchant}-${m.month}`} className="text-xs">
              {m.month} {m.merchant}: {m.orders}건
            </p>
          ))}
        </div>
        <div className="card text-sm">
          <h3 className="font-semibold">H5 입고 연동 예약</h3>
          <p>입고 전 예약 변경률 {pct(k.hypotheses.H5_inboundLinkedBooking.provisionalChangeRate)}</p>
          <p>입고 후 예약 변경률 {pct(k.hypotheses.H5_inboundLinkedBooking.firmChangeRate)}</p>
        </div>
        <div className="card text-sm">
          <h3 className="font-semibold">H6 운영자 통제 배차</h3>
          <p>자동 배정 {k.hypotheses.H6_dispatchMix.autoAllocated}건</p>
          <p>수동 배정 {k.hypotheses.H6_dispatchMix.manualAssigned}건</p>
          <p>수동 조정(이동/고정/해제) {k.hypotheses.H6_dispatchMix.manualOverrides}건</p>
        </div>
      </div>
    </>
  );
}
