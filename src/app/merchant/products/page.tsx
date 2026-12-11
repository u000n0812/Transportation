import { requirePageUser } from '@/server/auth/page';
import { listProducts } from '@/server/modules/merchants/merchant.service';
import { Badge, PageHeader } from '@/components/ui';
import { ProductForm } from '@/components/merchant/ProductForm';

export default async function ProductsPage() {
  const { user } = await requirePageUser(['ROLE_MERCHANT']);
  const rows = await listProducts(user.merchantId!);
  return (
    <>
      <PageHeader title="상품 관리" subtitle={`${rows.length}개 상품`} />
      <div className="space-y-4">
        <div className="card overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>상품명</th>
                <th>규격(cm)</th>
                <th>무게</th>
                <th>인원</th>
                <th>용량단위</th>
                <th>차량</th>
                <th>속성</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ mp, p }) => (
                <tr key={mp.id}>
                  <td className="font-mono">{mp.merchantSku}</td>
                  <td>{mp.productName}</td>
                  <td className="whitespace-nowrap">
                    {p.widthCm}×{p.depthCm}×{p.heightCm}
                  </td>
                  <td>{p.weightKg}kg</td>
                  <td>{p.requiredWorkers}명</td>
                  <td>{p.capacityUnits}</td>
                  <td>{p.vehicleClass}</td>
                  <td className="space-x-1">
                    {p.requiresInstallation && <Badge tone="blue">설치</Badge>}
                    {p.fragile && <Badge tone="amber">파손주의</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ProductForm />
      </div>
    </>
  );
}
