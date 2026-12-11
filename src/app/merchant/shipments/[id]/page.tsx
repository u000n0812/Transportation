import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { getShipmentDetail } from '@/server/modules/shipments/shipment-query';
import { ShipmentDetailView } from '@/components/shipments/ShipmentDetailView';
import { EtaAndLinkActions } from '@/components/merchant/MerchantShipmentActions';
import { PageHeader } from '@/components/ui';
import { ReturnPanel } from '@/components/shipments/ReturnPanel';

export default async function MerchantShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePageUser(['ROLE_MERCHANT']);
  const { id } = await params;
  const d = await getShipmentDetail(actor, id); // 다른 판매사 건이면 FORBIDDEN → error boundary
  const preArrival = ['CREATED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(d.shipment.status);
  return (
    <>
      <Link href="/merchant/orders" className="text-sm text-brand-700">
        ← 목록
      </Link>
      <PageHeader title="배송 상세" />
      <ShipmentDetailView
        d={d}
        actions={
          <>
            <EtaAndLinkActions shipmentId={id} canEditEta={preArrival} etaEndpoint={`/api/merchant/shipments/${id}/eta`} linkEndpoint={`/api/merchant/shipments/${id}/booking-link`} />
            <ReturnPanel shipmentId={id} status={d.shipment.status} pickupNeeded={d.returnInfo.pickupNeeded} pickup={d.returnInfo.pickup} ops={false} />
          </>
        }
      />
    </>
  );
}
