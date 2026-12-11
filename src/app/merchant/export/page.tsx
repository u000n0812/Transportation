import { requirePageUser } from '@/server/auth/page';
import { addDays, seoulDate } from '@/server/lib/clock';
import { PageHeader } from '@/components/ui';

export default async function ExportPage() {
  await requirePageUser(['ROLE_MERCHANT']);
  const today = seoulDate();
  return (
    <>
      <PageHeader title="정산용 데이터 export" subtitle="CSV (UTF-8 BOM). 고객 개인정보는 포함하지 않습니다." />
      <form action="/api/merchant/export" method="get" className="card flex flex-wrap items-end gap-2">
        <div>
          <label className="label" htmlFor="from">
            시작일
          </label>
          <input id="from" name="from" type="date" className="input" defaultValue={addDays(today, -30)} />
        </div>
        <div>
          <label className="label" htmlFor="to">
            종료일
          </label>
          <input id="to" name="to" type="date" className="input" defaultValue={today} />
        </div>
        <button className="btn-primary">CSV 다운로드</button>
      </form>
      <p className="mt-2 text-xs text-slate-500">컬럼: 배송번호, 주문번호, 상태, 배송일/시간대, 고객 결제액, 판매사 부담액(보조금), 용량단위, 배송완료시각(KST). 금액은 SAMPLE 가격 기준입니다.</p>
    </>
  );
}
