/**
 * 시스템 설정 기본값.
 * ⚠️ 여기 있는 모든 숫자는 실제 운영 데이터가 없는 "가정값(SAMPLE)"이다.
 * 운영 중에는 system_settings 테이블 값이 우선하며 관리자 Settings 화면에서 변경한다.
 * 부산 실증(docs/pilot.md) 후 실측 데이터로 재보정해야 한다.
 */
export const DEFAULT_SETTINGS = {
  /** 배송 시간대 (가정값) */
  time_windows: [
    { start: '09:00', end: '12:00' },
    { start: '12:00', end: '15:00' },
    { start: '15:00', end: '18:00' },
    { start: '18:00', end: '21:00' },
  ],
  /** 서비스 가능 지역: 구 → 배송 권역(zone). 목록에 없는 구는 서비스 불가 */
  service_area: {
    zones: { EAST: '동부권', CENTRAL: '중부권', WEST: '서부권' } as Record<string, string>,
    districts: {
      해운대구: 'EAST',
      수영구: 'EAST',
      남구: 'EAST',
      부산진구: 'CENTRAL',
      동래구: 'CENTRAL',
      연제구: 'CENTRAL',
      사하구: 'WEST',
      북구: 'WEST',
    } as Record<string, string>,
    /** 원거리 할증 대상 구 (가정값) */
    remoteDistricts: ['사하구', '북구'] as string[],
  },
  booking: {
    holdMinutes: 10,
    horizonDays: 14,
    /** 오늘 기준 최소 리드타임(일) */
    minLeadDays: 1,
    /** 잔여 capacity 비율이 이 값 이하이면 '잔여 적음' */
    lowThresholdRatio: 0.3,
    /** 예약 가능일 계산 버퍼(일) */
    buffers: { inspected: 1, arrivedUninspected: 2, etaMedium: 2, etaHigh: 1 },
    /** LOW confidence 는 예약 불가 */
    allowLowConfidence: false,
    quoteValidityMinutes: 30,
    bookingTokenTtlDays: 30,
    defaultSlotCapacityUnits: 12,
    /** 기사 운행 확정 후 고객 결제 기한(시간). 배송일 0시를 넘지 않는다 */
    paymentWindowHours: 24,
  },
  /**
   * 기사 정산 (가정값). 건별 수수료율·최저 보상은 fee_policies (버전 관리) 에서 관리하고,
   * 여기에는 바꾸기 어려워야 하는 바깥 한도만 둔다.
   */
  payout: {
    payoutTime: '17:00',
    /** 수수료율 상한 — 어떤 정책도 넘을 수 없음 */
    maxFeeRate: 0.15,
    /** 수수료 정책 변경 사전 고지 기간(일) */
    noticeDays: 14,
  },
  /** 기사 대체: 배송일 0시 기준 N시간 전(기본 6 → 전날 18시)까지 대체 기사가 없으면 운영자 배정 대상으로 올림 */
  replacement: {
    escalateHoursBefore: 6,
  },
  /** delivery_capacity_unit 가이드 가중치 (상품 등록 시 기본값 제안용, 가정값) */
  capacity_unit_guide: { 소형의자: 1, 매트리스: 2, 소파: 3, 대형장롱: 5 } as Record<string, number>,
  routing: {
    /** 도시 평균 주행속도 km/h — 가정값 (MockMapProvider) */
    avgUrbanSpeedKmh: 22,
    /** 직선거리 → 도로거리 보정계수 — 가정값 */
    detourFactor: 1.35,
    /** stop 당 기본 작업시간(분) — 가정값 */
    baseStopMinutes: 10,
    /** 엘리베이터 없음/계단 작업 시 층당 추가시간(분) — 가정값 */
    stairsMinutesPerFloor: 4,
  },
  /** 취소 정책: 수수료는 사업 결정 전까지 0 (정책 미확정) */
  cancellation_policy: {
    note: '정책 미확정 — 실제 수수료/환불 규정은 전자상거래법 검토 후 사업 결정 필요',
    stages: {
      BEFORE_BOOKING: { allowed: true, feeKrw: 0 },
      AFTER_BOOKING: { allowed: true, feeKrw: 0 },
      AFTER_ALLOCATION: { allowed: true, feeKrw: 0 },
      AFTER_DEPARTURE: { allowed: false, feeKrw: 0 },
    } as Record<string, { allowed: boolean; feeKrw: number }>,
    customerRescheduleAllowedUntil: 'AFTER_BOOKING',
  },
  /** 단위경제성 변수 — 모두 SAMPLE. 실제 계약/실측값으로 교체 필요 */
  unit_economics: {
    driverLaborKrwPerHour: 25000,
    helperLaborKrwPerHour: 18000,
    vehicleKrwPerDay: 90000,
    fuelKrwPerKm: 300,
    tollKrwPerRoute: 0,
    warehouseHandlingKrwPerOrder: 5000,
    storageKrwPerUnitDay: 300,
    pgFeeRate: 0.033,
    notificationKrwPerOrder: 50,
    claimExpectedCostKrwPerOrder: 1500,
    routeWorkHours: 9,
  },
  feature_flags: {
    dragDropDispatch: false,
    provisionalBooking: true,
  },
} as const;

export type SettingsShape = {
  time_windows: Array<{ start: string; end: string }>;
  service_area: { zones: Record<string, string>; districts: Record<string, string>; remoteDistricts: string[] };
  booking: {
    holdMinutes: number;
    horizonDays: number;
    minLeadDays: number;
    lowThresholdRatio: number;
    buffers: { inspected: number; arrivedUninspected: number; etaMedium: number; etaHigh: number };
    allowLowConfidence: boolean;
    quoteValidityMinutes: number;
    bookingTokenTtlDays: number;
    defaultSlotCapacityUnits: number;
    paymentWindowHours: number;
  };
  payout: { payoutTime: string; maxFeeRate: number; noticeDays: number };
  replacement: { escalateHoursBefore: number };
  capacity_unit_guide: Record<string, number>;
  routing: { avgUrbanSpeedKmh: number; detourFactor: number; baseStopMinutes: number; stairsMinutesPerFloor: number };
  cancellation_policy: {
    note: string;
    stages: Record<string, { allowed: boolean; feeKrw: number }>;
    customerRescheduleAllowedUntil: string;
  };
  unit_economics: {
    driverLaborKrwPerHour: number;
    helperLaborKrwPerHour: number;
    vehicleKrwPerDay: number;
    fuelKrwPerKm: number;
    tollKrwPerRoute: number;
    warehouseHandlingKrwPerOrder: number;
    storageKrwPerUnitDay: number;
    pgFeeRate: number;
    notificationKrwPerOrder: number;
    claimExpectedCostKrwPerOrder: number;
    routeWorkHours: number;
  };
  feature_flags: { dragDropDispatch: boolean; provisionalBooking: boolean };
};

export type SettingKey = keyof SettingsShape;
export const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as SettingKey[];

export const SETTING_DESCRIPTIONS: Record<SettingKey, string> = {
  time_windows: '고객 선택 가능 배송 시간대 (가정값)',
  service_area: '서비스 가능 구와 배송 권역 매핑',
  booking: '예약/홀드/버퍼 정책 (가정값)',
  payout: '기사 정산 지급 시각, 수수료율 상한, 정책 변경 고지 기간 (가정값)',
  replacement: '기사 대체 요청의 운영자 이관 시점 (배송 시작 N시간 전, 가정값)',
  capacity_unit_guide: 'delivery_capacity_unit 가이드 가중치 (가정값)',
  routing: '경로 계산 가정값 (속도, 보정계수, 작업시간)',
  cancellation_policy: '단계별 취소 정책 (정책 미확정)',
  unit_economics: '단위경제성 계산 변수 (SAMPLE)',
  feature_flags: '기능 플래그',
};
