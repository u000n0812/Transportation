import type { DbOrTx } from '../../db/client';
import { addresses } from '../../db/schema';
import { encryptPII } from '../../lib/crypto';
import { getMapProvider } from '../maps/map-provider';
import { getSetting } from '../settings/settings.service';

export type AddressInput = {
  postalCode?: string | null;
  roadAddress: string;
  detailAddress?: string | null;
  entranceInfo?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
};

/** 주소 저장: MapProvider 로 좌표/구 변환 → 서비스 가능 권역 판정 → 상세주소 등 PII 암호화 */
export async function createAddress(db: DbOrTx, customerId: string, input: AddressInput) {
  const geo = await getMapProvider().geocode({ roadAddress: input.roadAddress, postalCode: input.postalCode });
  const area = await getSetting('service_area', db);
  const zone = geo?.district ? (area.districts[geo.district] ?? null) : null;
  const [a] = await db
    .insert(addresses)
    .values({
      customerId,
      postalCode: input.postalCode ?? null,
      roadAddress: input.roadAddress,
      detailEnc: encryptPII(input.detailAddress),
      entranceInfoEnc: encryptPII(input.entranceInfo),
      recipientName: input.recipientName ?? null,
      recipientPhoneEnc: encryptPII(input.recipientPhone),
      district: geo?.district ?? null,
      zone,
      lat: geo?.lat ?? null,
      lng: geo?.lng ?? null,
      geocodeProvider: geo?.provider ?? null,
      serviceable: Boolean(zone && geo),
    })
    .returning();
  return a!;
}
