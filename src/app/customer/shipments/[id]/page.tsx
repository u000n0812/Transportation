import Link from 'next/link';
import { BookingFlow } from '@/components/customer/BookingFlow';

export default async function CustomerShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <>
      <Link href="/customer" className="text-sm text-brand-700">
        ← 내 배송
      </Link>
      <div className="mt-2">
        <BookingFlow access={{ shipmentId: id }} />
      </div>
    </>
  );
}
