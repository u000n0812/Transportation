import { requirePageUser } from '@/server/auth/page';
import { CSV_COLUMNS, listProducts } from '@/server/modules/merchants/merchant.service';
import { PageHeader } from '@/components/ui';
import { CsvUpload, OrderForm } from '@/components/merchant/OrderForm';

export default async function NewOrderPage() {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const products = (await listProducts(user.merchantId!)).map((r) => ({ sku: r.mp.merchantSku, name: r.mp.productName, units: r.p.capacityUnits }));
  return (
    <>
      <PageHeader title="주문 등록" subtitle="부산 배송 주문을 등록하면 고객 예약 링크가 생성됩니다." />
      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <OrderForm products={products} />
        <CsvUpload columns={CSV_COLUMNS} />
      </div>
    </>
  );
}
