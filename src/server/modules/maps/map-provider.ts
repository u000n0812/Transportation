import { sha256 } from '../../lib/crypto';
import { AppError } from '../../lib/errors';
import { env } from '../../config/env';

export type GeoPoint = { lat: number; lng: number };
export type GeocodeResult = GeoPoint & { district: string | null; provider: string; approximate: boolean };
export type TravelMatrix = { km: number[][]; min: number[][] };

/** 지도 provider 추상화 (ADR-004). 실서비스 후보: Kakao, NAVER */
export interface MapProvider {
  readonly name: string;
  geocode(input: { roadAddress: string; postalCode?: string | null }): Promise<GeocodeResult | null>;
  travelMatrix(points: GeoPoint[], opts: { avgSpeedKmh: number; detourFactor: number }): Promise<TravelMatrix>;
}

/**
 * 구 중심 좌표 (대략값, 개발용). 실제 지오코딩 결과가 아니다.
 * MockMapProvider 는 주소 문자열의 해시로 ±0.01° 이내의 결정적(deterministic) 지터를 더한다.
 */
export const BUSAN_DISTRICT_CENTROIDS: Record<string, GeoPoint> = {
  해운대구: { lat: 35.1631, lng: 129.1636 },
  수영구: { lat: 35.1455, lng: 129.1131 },
  남구: { lat: 35.1366, lng: 129.0843 },
  부산진구: { lat: 35.1629, lng: 129.0532 },
  동래구: { lat: 35.2049, lng: 129.0837 },
  연제구: { lat: 35.1762, lng: 129.0799 },
  사하구: { lat: 35.1046, lng: 128.9748 },
  북구: { lat: 35.1972, lng: 128.9903 },
  사상구: { lat: 35.1526, lng: 128.9915 },
  금정구: { lat: 35.243, lng: 129.0922 },
  중구: { lat: 35.1063, lng: 129.0323 },
  서구: { lat: 35.0979, lng: 129.0243 },
  동구: { lat: 35.1293, lng: 129.0454 },
  영도구: { lat: 35.0911, lng: 129.0679 },
  강서구: { lat: 35.2122, lng: 128.9806 },
  기장군: { lat: 35.2446, lng: 129.2222 },
};

export function extractDistrict(address: string): string | null {
  // '부산광역시 해운대구 ...' 또는 '부산 해운대구 ...'
  for (const d of Object.keys(BUSAN_DISTRICT_CENTROIDS)) {
    const re = new RegExp(`(^|\\s)${d}(\\s|$)`);
    if (re.test(address)) return d;
  }
  return null;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const R = 6371;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * 개발/테스트용 지도 provider.
 * 이동시간 = haversine 거리 × 도로 보정계수(가정값) ÷ 도시 평균속도(가정값).
 */
export class MockMapProvider implements MapProvider {
  readonly name = 'mock';

  async geocode(input: { roadAddress: string }): Promise<GeocodeResult | null> {
    const district = extractDistrict(input.roadAddress);
    if (!district) return null;
    const c = BUSAN_DISTRICT_CENTROIDS[district]!;
    const h = sha256(input.roadAddress);
    const j1 = (parseInt(h.slice(0, 8), 16) / 0xffffffff - 0.5) * 0.02;
    const j2 = (parseInt(h.slice(8, 16), 16) / 0xffffffff - 0.5) * 0.02;
    return { lat: +(c.lat + j1).toFixed(6), lng: +(c.lng + j2).toFixed(6), district, provider: this.name, approximate: true };
  }

  async travelMatrix(points: GeoPoint[], opts: { avgSpeedKmh: number; detourFactor: number }): Promise<TravelMatrix> {
    return mockTravelMatrix(points, opts);
  }
}

export function mockTravelMatrix(points: GeoPoint[], opts: { avgSpeedKmh: number; detourFactor: number }): TravelMatrix {
  const n = points.length;
  const km: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const min: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const d = haversineKm(points[i]!, points[j]!) * opts.detourFactor;
      km[i]![j] = +d.toFixed(2);
      min[i]![j] = d < 0.05 ? 0 : Math.max(2, Math.round((d / opts.avgSpeedKmh) * 60));
    }
  return { km, min };
}

/**
 * 실서비스 adapter 자리표시자.
 * 실제 구현 전 공식 문서(Kakao Local API / NAVER Maps Geocoding·Directions)의
 * 최신 엔드포인트·인증 방식·이용약관(캐싱/저장 제한)을 확인해야 한다.
 */
class UnconfiguredMapProvider implements MapProvider {
  constructor(readonly name: string) {}
  async geocode(): Promise<GeocodeResult | null> {
    throw new AppError('INTERNAL_ERROR', `${this.name} 지도 adapter 는 MVP 에서 미구현입니다. MAP_PROVIDER=mock 을 사용하세요.`);
  }
  async travelMatrix(): Promise<TravelMatrix> {
    throw new AppError('INTERNAL_ERROR', `${this.name} 지도 adapter 는 MVP 에서 미구현입니다.`);
  }
}

export function getMapProvider(): MapProvider {
  switch (env().MAP_PROVIDER) {
    case 'kakao':
      return new UnconfiguredMapProvider('kakao');
    case 'naver':
      return new UnconfiguredMapProvider('naver');
    default:
      return new MockMapProvider();
  }
}
