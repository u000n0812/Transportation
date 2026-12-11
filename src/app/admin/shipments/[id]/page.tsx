import Link from 'next/link';
import { requirePageUser } from '@/server/auth/page';
import { getShipmentDetail } from '@/server/modules/shipments/shipment-query';
import { ShipmentDetailView } from '@/components/shipments/ShipmentDetailView';
import { EtaAndLinkActions } from '@/components/merchant/MerchantShipmentActions';
import { AdminShipmentActions } from '@/components/admin/AdminWidgets';
import { PageHeader } from '@/components/ui';
import { ReturnPanel } from '@/components/shipments/ReturnPanel';

export default async function AdminShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor } = await requirePageUser(['ROLE_ADMIN']);
  const { id } = await params;
  const d = await getShipmentDetail(actor, id);
  const preArrival = ['CREATED', 'INBOUND_PENDING', 'INBOUND_CONFIRMED'].includes(d.shipment.status);
  const hasActive = d.bookings.some((b) => ['PENDING_PAYMENT', 'CONFIRMED'].includes(b.status));
  return (
    <>
      <Link href="/admin/shipments" className="text-sm text-brand-700">
        ← Shipments
      </Link>
      <PageHeader title="배송 상세 (운영)" />
      <ShipmentDetailView
        d={d}
        actions={
          <>
            <AdminShipmentActions shipmentId={id} status={d.shipment.status} nextStatuses={d.nextStatuses} hasActiveBooking={hasActive} />
            <ReturnPanel shipmentId={id} status={d.shipment.status} pickupNeeded={d.returnInfo.pickupNeeded} pickup={d.returnInfo.pickup} ops={true} />
            <EtaAndLinkActions shipmentId={id} canEditEta={preArrival} etaEndpoint={`/api/admin/shipments/${id}`} linkEndpoint={`/api/admin/shipments/${id}`} linkBody={{ action: 'reissue_link' }} />
          </>
        }
      />
    </>
  );
}
