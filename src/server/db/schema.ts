/**
 * BigSlot 데이터베이스 스키마 (Drizzle ORM, PostgreSQL)
 *
 * 원칙
 * - 모든 timestamp 는 timestamptz(UTC 저장). UI 에서 Asia/Seoul 로 변환한다.
 * - 배송일(date)은 Asia/Seoul 기준 현지 날짜 문자열(YYYY-MM-DD).
 * - 금액은 KRW 정수(integer). 부동소수점 금지.
 * - PII(전화번호, 상세주소, 공동현관 정보)는 애플리케이션 레벨 AES-256-GCM 으로 암호화하여 *_enc 컬럼에 저장한다.
 *   검색이 필요한 전화번호는 HMAC 해시(phone_hash)로만 index 한다. (평문 PII 를 index 에 넣지 않음)
 */
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const createdAt = () => ts('created_at').notNull().defaultNow();
const updatedAt = () => ts('updated_at').notNull().defaultNow();
const id = () => uuid('id').primaryKey().defaultRandom();

// ---------------------------------------------------------------- enums
export const roleEnum = pgEnum('role', [
  'ROLE_CUSTOMER',
  'ROLE_MERCHANT',
  'ROLE_DRIVER',
  'ROLE_ADMIN',
  // 향후 확장용 (RBAC 매핑만 정의, 화면 없음)
  'ROLE_WAREHOUSE',
  'ROLE_INSTALLER',
  'ROLE_SUPPORT',
  'ROLE_FINANCE',
]);

export const shipmentStatusEnum = pgEnum('shipment_status', [
  'CREATED',
  'INBOUND_PENDING',
  'INBOUND_CONFIRMED',
  'ARRIVED_AT_HUB',
  'INSPECTION_PENDING',
  'INSPECTED_OK',
  'INSPECTED_DAMAGED',
  'STORED',
  'BOOKING_AVAILABLE',
  'BOOKED',
  'ALLOCATED',
  'LOADING',
  'OUT_FOR_DELIVERY',
  'ARRIVED',
  'INSTALLING',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURN_REQUESTED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
  'CLAIM_OPEN',
  'CLAIM_RESOLVED',
]);

export const etaConfidenceEnum = pgEnum('eta_confidence', ['LOW', 'MEDIUM', 'HIGH']);
export const productCategoryEnum = pgEnum('product_category', ['FURNITURE', 'MATTRESS', 'APPLIANCE', 'FITNESS', 'OFFICE', 'OTHER']);
export const vehicleClassEnum = pgEnum('vehicle_class', ['VAN', 'TRUCK_1T', 'TRUCK_2_5T']);
export const slotStatusEnum = pgEnum('slot_status', ['OPEN', 'LOW', 'FULL', 'CLOSED']);
export const holdStatusEnum = pgEnum('hold_status', ['ACTIVE', 'CONVERTED', 'RELEASED', 'EXPIRED']);
export const bookingStatusEnum = pgEnum('booking_status', ['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'FAILED', 'COMPLETED']);
export const paymentStatusEnum = pgEnum('payment_status', ['READY', 'CONFIRMED', 'FAILED', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED']);
export const routeStatusEnum = pgEnum('route_status', ['PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
export const stopStatusEnum = pgEnum('stop_status', ['PENDING', 'ARRIVED', 'INSTALLING', 'COMPLETED', 'FAILED', 'REMOVED']);
/** route stop 종류: 고객 배송 / 귀로 집하(판매사 출고지 → 거점) */
export const stopKindEnum = pgEnum('stop_kind', ['DELIVERY', 'PICKUP']);
export const pickupStatusEnum = pgEnum('pickup_status', ['REQUESTED', 'PICKED_UP', 'FAILED', 'CANCELLED']);
export const failReasonEnum = pgEnum('fail_reason', [
  'CUSTOMER_ABSENT',
  'ACCESS_PROBLEM',
  'ITEM_DAMAGED',
  'VEHICLE_ACCESS',
  'INSTALLATION_IMPOSSIBLE',
  'CUSTOMER_REFUSED',
  'OTHER',
]);
export const claimTypeEnum = pgEnum('claim_type', [
  'DAMAGE',
  'MISSING_ITEM',
  'WRONG_ITEM',
  'INSTALLATION_DAMAGE',
  'PROPERTY_DAMAGE',
  'NOT_INSTALLED',
  'BAD_INSTALLATION',
  'OTHER',
  'QUALITY_DEFECT',
  'NOT_RECEIVED',
]);
export const claimStatusEnum = pgEnum('claim_status', ['OPEN', 'INVESTIGATING', 'MERCHANT_REVIEW', 'CARRIER_REVIEW', 'RESOLVED', 'REJECTED']);
export const damageStageEnum = pgEnum('damage_stage', ['INBOUND', 'WAREHOUSE', 'LOADING', 'DELIVERY', 'INSTALLATION', 'UNKNOWN']);
export const filePurposeEnum = pgEnum('file_purpose', [
  'INBOUND_INSPECTION',
  'WAREHOUSE',
  'LOADING',
  'DELIVERY',
  'INSTALLATION',
  'CLAIM',
  'SITE',
  'SIGNATURE',
]);
export const inventoryStatusEnum = pgEnum('inventory_status', ['EXPECTED', 'IN_STOCK', 'LOADED', 'DELIVERED', 'DAMAGED', 'RETURNED']);
export const inboundStatusEnum = pgEnum('inbound_status', ['PENDING', 'CONFIRMED', 'ARRIVED', 'CANCELLED']);
export const notificationStatusEnum = pgEnum('notification_status', ['QUEUED', 'SENT', 'FAILED']);
export const exceptionTypeEnum = pgEnum('exception_type', [
  'INBOUND_DELAY',
  'DAMAGED_AFTER_INBOUND',
  'ETA_CHANGED_AFTER_BOOKING',
  'CUSTOMER_ABSENT',
  'ELEVATOR_OUT_OF_ORDER',
  'EXTRA_STAIRS_WORK',
  'PARKING_UNAVAILABLE',
  'VEHICLE_ACCESS_BLOCKED',
  'ITEM_LARGER_THAN_VEHICLE',
  'INSTALLER_SHORTAGE',
  'DRIVER_ABSENT',
  'VEHICLE_BREAKDOWN',
  'OVERBOOKING',
  'DELIVERY_DELAY',
  'CUSTOMER_RESCHEDULE',
  'MERCHANT_CANCEL',
  'PARTIAL_DELIVERY',
  'PARTIAL_DAMAGE',
  'REDELIVERY',
  'OTHER',
]);
export const jobStatusEnum = pgEnum('job_status', ['PENDING', 'RUNNING', 'DONE', 'FAILED']);

// ---------------------------------------------------------------- identity
export const hubs = pgTable('hubs', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  address: text('address').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  storageCapacityUnits: integer('storage_capacity_units').notNull().default(500),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const merchants = pgTable('merchants', {
  id: id(),
  code: text('code').notNull().unique(),
  name: text('name').notNull(),
  contactEmail: text('contact_email'),
  /** 판매사 계약 조건 (SAMPLE): { subsidyKrwPerOrder, merchantFeeKrwPerOrder } */
  contract: jsonb('contract').$type<{ subsidyKrwPerOrder: number; merchantFeeKrwPerOrder: number }>().notNull().default({ subsidyKrwPerOrder: 0, merchantFeeKrwPerOrder: 0 }),
  active: boolean('active').notNull().default(true),
  createdAt: createdAt(),
});

export const customers = pgTable(
  'customers',
  {
    id: id(),
    name: text('name').notNull(),
    phoneEnc: text('phone_enc'),
    /** HMAC-SHA256(phone, SESSION_SECRET) — 평문 전화번호 대신 조회용 */
    phoneHash: text('phone_hash'),
    phoneLast4: text('phone_last4'),
    anonymizedAt: ts('anonymized_at'),
    createdAt: createdAt(),
  },
  (t) => [index('customers_phone_hash_idx').on(t.phoneHash)],
);

export const drivers = pgTable('drivers', {
  id: id(),
  name: text('name').notNull(),
  phoneEnc: text('phone_enc'),
  phoneLast4: text('phone_last4'),
  active: boolean('active').notNull().default(true),
  skills: jsonb('skills').$type<string[]>().notNull().default([]),
  maxWorkMinutes: integer('max_work_minutes').notNull().default(600),
  homeHubId: uuid('home_hub_id').references(() => hubs.id),
  createdAt: createdAt(),
});

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: roleEnum('role').notNull(),
    displayName: text('display_name').notNull(),
    merchantId: uuid('merchant_id').references(() => merchants.id),
    driverId: uuid('driver_id').references(() => drivers.id),
    customerId: uuid('customer_id').references(() => customers.id),
    active: boolean('active').notNull().default(true),
    lastLoginAt: ts('last_login_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('users_email_uq').on(sql`lower(${t.email})`)],
);

export const sessions = pgTable(
  'sessions',
  {
    /** sha256(token). 원본 토큰은 쿠키에만 존재 */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: ts('expires_at').notNull(),
    ip: text('ip'),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

// ---------------------------------------------------------------- catalog
/** 플랫폼 표준화 물품 규격 (Product) */
export const products = pgTable('products', {
  id: id(),
  category: productCategoryEnum('category').notNull(),
  name: text('name').notNull(),
  widthCm: integer('width_cm').notNull(),
  depthCm: integer('depth_cm').notNull(),
  heightCm: integer('height_cm').notNull(),
  weightKg: doublePrecision('weight_kg').notNull(),
  packageCount: integer('package_count').notNull().default(1),
  fragile: boolean('fragile').notNull().default(false),
  requiresInstallation: boolean('requires_installation').notNull().default(false),
  requiredWorkers: integer('required_workers').notNull().default(1),
  vehicleClass: vehicleClassEnum('vehicle_class').notNull().default('TRUCK_1T'),
  /** delivery_capacity_unit 가중치 (초기 가정값, 실증 후 재보정) */
  capacityUnits: integer('capacity_units').notNull(),
  /** 상품별 취급시간(분), 설치시간(분) — 가정값 */
  handlingMinutes: integer('handling_minutes').notNull().default(15),
  installMinutes: integer('install_minutes').notNull().default(0),
  handlingNotes: text('handling_notes'),
  createdAt: createdAt(),
});

/** 판매사 SKU ↔ 표준 물품 매핑 (MerchantProduct) */
export const merchantProducts = pgTable(
  'merchant_products',
  {
    id: id(),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.id),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id),
    merchantSku: text('merchant_sku').notNull(),
    productName: text('product_name').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('merchant_products_sku_uq').on(t.merchantId, t.merchantSku)],
);

// ---------------------------------------------------------------- orders & shipments
export const addresses = pgTable('addresses', {
  id: id(),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  postalCode: text('postal_code'),
  roadAddress: text('road_address').notNull(),
  detailEnc: text('detail_enc'),
  entranceInfoEnc: text('entrance_info_enc'),
  recipientName: text('recipient_name'),
  recipientPhoneEnc: text('recipient_phone_enc'),
  district: text('district'),
  zone: text('zone'),
  lat: doublePrecision('lat'),
  lng: doublePrecision('lng'),
  geocodeProvider: text('geocode_provider'),
  serviceable: boolean('serviceable').notNull().default(false),
  createdAt: createdAt(),
});

export const orders = pgTable(
  'orders',
  {
    id: id(),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.id),
    merchantOrderNo: text('merchant_order_no').notNull(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    addressId: uuid('address_id').references(() => addresses.id),
    requestedDate: date('requested_date', { mode: 'string' }),
    specialNotes: text('special_notes'),
    status: text('status').notNull().default('ACTIVE'),
    source: text('source').notNull().default('PORTAL'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('orders_merchant_order_no_uq').on(t.merchantId, t.merchantOrderNo), index('orders_created_idx').on(t.createdAt)],
);

export const orderItems = pgTable('order_items', {
  id: id(),
  orderId: uuid('order_id')
    .notNull()
    .references(() => orders.id, { onDelete: 'cascade' }),
  merchantProductId: uuid('merchant_product_id')
    .notNull()
    .references(() => merchantProducts.id),
  quantity: integer('quantity').notNull(),
});

export type SiteConditions = {
  hasElevator: boolean;
  elevatorUsable: boolean;
  floor: number;
  stairsWork: boolean;
  parkingAvailable: boolean;
  vehicleRestriction: boolean;
  ladderTruckLikely: boolean;
  moveExistingFurniture: boolean;
  disposeExistingFurniture: boolean;
  installationRequested: boolean;
  wallMount: boolean;
  accessRestrictedHours?: string | null;
  notes?: string | null;
};

/** 고객이 신청할 때 본 취소·반품·보상 조건 */
export type PolicySnapshot = {
  cancelStages: Record<string, { allowed: boolean; feeKrw: number }>;
  returns: { changeOfMindDays: number; defectDays: number; changeOfMindFeeKrw: number };
  failedDeliveryFeeKrw: number;
  lateGraceMinutes: number;
  lateCompensationRate: number;
};

export const shipments = pgTable(
  'shipments',
  {
    id: id(),
    code: text('code').notNull().unique(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.id),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    addressId: uuid('address_id').references(() => addresses.id),
    hubId: uuid('hub_id')
      .notNull()
      .references(() => hubs.id),
    status: shipmentStatusEnum('status').notNull().default('CREATED'),
    totalCapacityUnits: integer('total_capacity_units').notNull(),
    totalWeightKg: doublePrecision('total_weight_kg').notNull(),
    totalVolumeM3: doublePrecision('total_volume_m3').notNull().default(0),
    requiredWorkers: integer('required_workers').notNull().default(1),
    requiresInstallation: boolean('requires_installation').notNull().default(false),
    fragile: boolean('fragile').notNull().default(false),
    maxVehicleClass: vehicleClassEnum('max_vehicle_class').notNull().default('TRUCK_1T'),
    actualArrivalAt: ts('actual_arrival_at'),
    storedAt: ts('stored_at'),
    deliveredAt: ts('delivered_at'),
    bookingTokenHash: text('booking_token_hash'),
    bookingTokenExpiresAt: ts('booking_token_expires_at'),
    siteConditions: jsonb('site_conditions').$type<SiteConditions>(),
    siteConditionsCompletedAt: ts('site_conditions_completed_at'),
    version: integer('version').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('shipments_status_idx').on(t.status),
    index('shipments_merchant_idx').on(t.merchantId, t.createdAt),
    index('shipments_customer_idx').on(t.customerId),
    uniqueIndex('shipments_booking_token_uq').on(t.bookingTokenHash),
  ],
);

export const shipmentItems = pgTable('shipment_items', {
  id: id(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .references(() => shipments.id, { onDelete: 'cascade' }),
  orderItemId: uuid('order_item_id').references(() => orderItems.id),
  merchantProductId: uuid('merchant_product_id')
    .notNull()
    .references(() => merchantProducts.id),
  quantity: integer('quantity').notNull(),
});

export const shipmentStatusHistory = pgTable(
  'shipment_status_history',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    actorUserId: uuid('actor_user_id'),
    actorRole: text('actor_role').notNull(),
    oldStatus: shipmentStatusEnum('old_status'),
    newStatus: shipmentStatusEnum('new_status').notNull(),
    reason: text('reason'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('ssh_shipment_idx').on(t.shipmentId, t.createdAt)],
);

// ---------------------------------------------------------------- inbound / warehouse
export const inbounds = pgTable(
  'inbounds',
  {
    id: id(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.id),
    hubId: uuid('hub_id')
      .notNull()
      .references(() => hubs.id),
    status: inboundStatusEnum('status').notNull().default('PENDING'),
    eta: date('eta', { mode: 'string' }),
    etaConfidence: etaConfidenceEnum('eta_confidence'),
    etaHistory: jsonb('eta_history').$type<Array<{ eta: string | null; confidence: string | null; changedAt: string; by: string }>>().notNull().default([]),
    carrierNote: text('carrier_note'),
    arrivedAt: ts('arrived_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('inbounds_shipment_uq').on(t.shipmentId), index('inbounds_eta_idx').on(t.eta)],
);

export const files = pgTable(
  'files',
  {
    id: id(),
    storageProvider: text('storage_provider').notNull(),
    storageKey: text('storage_key').notNull(),
    mime: text('mime').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    purpose: filePurposeEnum('purpose').notNull(),
    shipmentId: uuid('shipment_id').references(() => shipments.id),
    uploadedBy: uuid('uploaded_by'),
    isMock: boolean('is_mock').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('files_shipment_idx').on(t.shipmentId, t.purpose)],
);

export const inventoryUnits = pgTable(
  'inventory_units',
  {
    id: id(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id, { onDelete: 'cascade' }),
    hubId: uuid('hub_id')
      .notNull()
      .references(() => hubs.id),
    label: text('label').notNull().unique(),
    packageIndex: integer('package_index').notNull(),
    status: inventoryStatusEnum('status').notNull().default('EXPECTED'),
    locationCode: text('location_code'),
    capacityUnits: integer('capacity_units').notNull().default(1),
    receivedAt: ts('received_at'),
    releasedAt: ts('released_at'),
  },
  (t) => [index('inventory_status_idx').on(t.hubId, t.status)],
);

export const inspections = pgTable('inspections', {
  id: id(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .references(() => shipments.id, { onDelete: 'cascade' }),
  result: text('result').notNull(), // OK | DAMAGED
  notes: text('notes'),
  photoFileIds: jsonb('photo_file_ids').$type<string[]>().notNull().default([]),
  inspectorUserId: uuid('inspector_user_id'),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- capacity & booking
export const deliverySlots = pgTable(
  'delivery_slots',
  {
    id: id(),
    date: date('date', { mode: 'string' }).notNull(),
    windowStart: text('window_start').notNull(), // 'HH:MM' Asia/Seoul
    windowEnd: text('window_end').notNull(),
    zone: text('zone').notNull(),
    hubId: uuid('hub_id')
      .notNull()
      .references(() => hubs.id),
    capacityUnits: integer('capacity_units').notNull(),
    reservedUnits: integer('reserved_units').notNull().default(0),
    softHoldUnits: integer('soft_hold_units').notNull().default(0),
    status: slotStatusEnum('status').notNull().default('OPEN'),
    version: integer('version').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('delivery_slots_uq').on(t.date, t.zone, t.windowStart),
    index('delivery_slots_date_idx').on(t.date),
    // DB 수준 최종 방어선: 어떤 코드 경로도 capacity 를 초과할 수 없다 (ADR-002)
    check('delivery_slots_capacity_ck', sql`${t.reservedUnits} >= 0 AND ${t.softHoldUnits} >= 0 AND ${t.reservedUnits} + ${t.softHoldUnits} <= ${t.capacityUnits}`),
  ],
);

export const bookingHolds = pgTable(
  'booking_holds',
  {
    id: id(),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => deliverySlots.id),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    units: integer('units').notNull(),
    status: holdStatusEnum('status').notNull().default('ACTIVE'),
    expiresAt: ts('expires_at').notNull(),
    releasedAt: ts('released_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('booking_holds_slot_idx').on(t.slotId, t.status, t.expiresAt),
    uniqueIndex('booking_holds_one_active_uq')
      .on(t.shipmentId)
      .where(sql`status = 'ACTIVE'`),
  ],
);

export const pricingRules = pgTable('pricing_rules', {
  id: id(),
  code: text('code').notNull().unique(),
  label: text('label').notNull(),
  amountKrw: integer('amount_krw').notNull(),
  /** 무료 허용치 등 규칙별 임계값 (예: 무료 거리 km, 무료 보관일) */
  threshold: integer('threshold').notNull().default(0),
  unitLabel: text('unit_label').notNull().default('건'),
  /** 현장에서 변경될 수 있는 항목 여부 (견적 화면에 표시) */
  fieldVariable: boolean('field_variable').notNull().default(false),
  isSample: boolean('is_sample').notNull().default(true),
  active: boolean('active').notNull().default(true),
  description: text('description'),
  updatedAt: updatedAt(),
  updatedBy: uuid('updated_by'),
});

export const quotes = pgTable('quotes', {
  id: id(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .references(() => shipments.id),
  slotId: uuid('slot_id').references(() => deliverySlots.id),
  input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  result: jsonb('result').$type<Record<string, unknown>>().notNull(),
  totalKrw: integer('total_krw').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
});

export const bookings = pgTable(
  'bookings',
  {
    id: id(),
    code: text('code').notNull().unique(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => deliverySlots.id),
    holdId: uuid('hold_id').references(() => bookingHolds.id),
    quoteId: uuid('quote_id').references(() => quotes.id),
    deliveryDate: date('delivery_date', { mode: 'string' }).notNull(),
    windowStart: text('window_start').notNull(),
    windowEnd: text('window_end').notNull(),
    zone: text('zone').notNull(),
    units: integer('units').notNull(),
    status: bookingStatusEnum('status').notNull().default('PENDING_PAYMENT'),
    /** 미입고 상태(입고예정일 기준)로 잡은 예약 */
    provisional: boolean('provisional').notNull().default(false),
    /** 가격 정책이 바뀌어도 기존 예약 가격이 바뀌지 않도록 견적 snapshot 저장 */
    quoteSnapshot: jsonb('quote_snapshot').$type<Record<string, unknown>>().notNull(),
    totalKrw: integer('total_krw').notNull(),
    needsReschedule: boolean('needs_reschedule').notNull().default(false),
    rescheduleCount: integer('reschedule_count').notNull().default(0),
    cancelStage: text('cancel_stage'),
    cancelFeeKrw: integer('cancel_fee_krw'),
    cancelledAt: ts('cancelled_at'),
    confirmedAt: ts('confirmed_at'),
    /**
     * 기사 운행 확정 시각. null 이면 "기사 확정 대기"(결제 불가).
     * 확정되는 순간 차량·기사·재고가 이 예약에 묶이고, 고객은 payment_due_at 까지 결제해야 한다.
     */
    driverConfirmedAt: ts('driver_confirmed_at'),
    paymentDueAt: ts('payment_due_at'),
    /** 기사 확정 시점에 고정한 수수료율·기사 보상액 (이후 정책 변경·기사 대체와 무관하게 유지) */
    feePolicyId: uuid('fee_policy_id'),
    driverFeeRate: doublePrecision('driver_fee_rate'),
    driverPayKrw: integer('driver_pay_krw'),
    /** 신청 시점의 취소·반품·보상 조건 (이후 설정이 바뀌어도 이 조건을 적용) */
    policySnapshot: jsonb('policy_snapshot').$type<PolicySnapshot>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('bookings_date_idx').on(t.deliveryDate, t.status),
    uniqueIndex('bookings_one_active_uq')
      .on(t.shipmentId)
      .where(sql`status IN ('PENDING_PAYMENT','CONFIRMED')`),
  ],
);

// ---------------------------------------------------------------- payments
export const payments = pgTable(
  'payments',
  {
    id: id(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    /** BOOKING(예약 배송비) | EXTRA(고객이 승인한 현장 추가비) */
    purpose: text('purpose').notNull().default('BOOKING'),
    provider: text('provider').notNull(),
    providerPaymentId: text('provider_payment_id'),
    amountKrw: integer('amount_krw').notNull(),
    refundedKrw: integer('refunded_krw').notNull().default(0),
    status: paymentStatusEnum('status').notNull().default('READY'),
    idempotencyKey: text('idempotency_key').notNull(),
    confirmedAt: ts('confirmed_at'),
    raw: jsonb('raw').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('payments_idem_uq').on(t.idempotencyKey), index('payments_booking_idx').on(t.bookingId)],
);

export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    processedAt: ts('processed_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('pwe_event_uq').on(t.provider, t.eventId)],
);

export const refunds = pgTable(
  'refunds',
  {
    id: id(),
    paymentId: uuid('payment_id')
      .notNull()
      .references(() => payments.id),
    amountKrw: integer('amount_krw').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('COMPLETED'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('refunds_idem_uq').on(t.idempotencyKey)],
);

// ---------------------------------------------------------------- fleet
export const driverShifts = pgTable(
  'driver_shifts',
  {
    id: id(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    date: date('date', { mode: 'string' }).notNull(),
    startTime: text('start_time').notNull(),
    endTime: text('end_time').notNull(),
  },
  (t) => [uniqueIndex('driver_shifts_uq').on(t.driverId, t.date)],
);

export const vehicles = pgTable('vehicles', {
  id: id(),
  name: text('name').notNull(),
  vehicleType: vehicleClassEnum('vehicle_type').notNull(),
  maxWeightKg: integer('max_weight_kg').notNull(),
  maxVolumeM3: doublePrecision('max_volume_m3').notNull(),
  maxCapacityUnits: integer('max_capacity_units').notNull(),
  active: boolean('active').notNull().default(true),
  homeHubId: uuid('home_hub_id').references(() => hubs.id),
  createdAt: createdAt(),
});

export const deliveryTeams = pgTable(
  'delivery_teams',
  {
    id: id(),
    date: date('date', { mode: 'string' }).notNull(),
    name: text('name').notNull(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    assistantDriverId: uuid('assistant_driver_id').references(() => drivers.id),
    installerDriverId: uuid('installer_driver_id').references(() => drivers.id),
    vehicleId: uuid('vehicle_id')
      .notNull()
      .references(() => vehicles.id),
    active: boolean('active').notNull().default(true),
  },
  (t) => [uniqueIndex('teams_driver_uq').on(t.date, t.driverId), uniqueIndex('teams_vehicle_uq').on(t.date, t.vehicleId)],
);

export const routes = pgTable(
  'routes',
  {
    id: id(),
    date: date('date', { mode: 'string' }).notNull(),
    teamId: uuid('team_id')
      .notNull()
      .references(() => deliveryTeams.id),
    vehicleId: uuid('vehicle_id')
      .notNull()
      .references(() => vehicles.id),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    hubId: uuid('hub_id')
      .notNull()
      .references(() => hubs.id),
    status: routeStatusEnum('status').notNull().default('PLANNED'),
    engine: text('engine').notNull().default('heuristic'),
    plannedStartAt: ts('planned_start_at'),
    plannedEndAt: ts('planned_end_at'),
    plannedDistanceKm: doublePrecision('planned_distance_km').notNull().default(0),
    plannedDurationMin: integer('planned_duration_min').notNull().default(0),
    /** 계획상 빈 차(적재 0)로 달린 거리. 귀로 집하로 줄이는 것이 목표 */
    plannedEmptyKm: doublePrecision('planned_empty_km').notNull().default(0),
    /** 기사가 직접 확정한 운행: ONE_WAY(가는 길 배송만) | ROUND_TRIP(돌아오는 길 귀로 집하 포함) */
    tripDirection: text('trip_direction'),
    tripZone: text('trip_zone'),
    driverConfirmedAt: ts('driver_confirmed_at'),
    /** 같은 배송만 하고 귀로 집하가 없었다면의 공차 km (절감 효과 비교 기준) */
    baselineEmptyKm: doublePrecision('baseline_empty_km').notNull().default(0),
    actualStartedAt: ts('actual_started_at'),
    completedAt: ts('completed_at'),
    createdAt: createdAt(),
  },
  (t) => [index('routes_date_idx').on(t.date), uniqueIndex('routes_team_uq').on(t.teamId)],
);

export const routeStops = pgTable(
  'route_stops',
  {
    id: id(),
    routeId: uuid('route_id')
      .notNull()
      .references(() => routes.id, { onDelete: 'cascade' }),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    bookingId: uuid('booking_id').references(() => bookings.id),
    kind: stopKindEnum('kind').notNull().default('DELIVERY'),
    /** kind=PICKUP 일 때 집하 요청 */
    pickupId: uuid('pickup_id').references((): AnyPgColumn => inboundPickups.id),
    sequence: integer('sequence').notNull(),
    status: stopStatusEnum('status').notNull().default('PENDING'),
    /** 운영자가 고정한 stop. replan 시 이동하지 않음 */
    locked: boolean('locked').notNull().default(false),
    plannedArrivalAt: ts('planned_arrival_at'),
    plannedDepartureAt: ts('planned_departure_at'),
    serviceMinutes: integer('service_minutes').notNull().default(0),
    legDistanceKm: doublePrecision('leg_distance_km').notNull().default(0),
    legDurationMin: integer('leg_duration_min').notNull().default(0),
    actualArrivalAt: ts('actual_arrival_at'),
    completedAt: ts('completed_at'),
    failReason: failReasonEnum('fail_reason'),
    failNote: text('fail_note'),
    feasibilityWarning: text('feasibility_warning'),
    /** 앞선 배송의 실제 진행으로 다시 계산한 도착 예정 (없으면 planned_arrival_at) */
    etaAt: ts('eta_at'),
    /** 고객에게 마지막으로 알린 도착 예정 / 시간대 초과 안내 시각 */
    etaNotifiedAt: ts('eta_notified_at'),
    lateFlaggedAt: ts('late_flagged_at'),
  },
  (t) => [
    index('route_stops_route_seq_idx').on(t.routeId, t.sequence),
    uniqueIndex('route_stops_active_shipment_uq')
      .on(t.shipmentId)
      .where(sql`status IN ('PENDING','ARRIVED','INSTALLING')`),
    check('route_stops_pickup_ref_ck', sql`${t.kind} = 'DELIVERY' OR ${t.pickupId} IS NOT NULL`),
  ],
);

export const proofsOfDelivery = pgTable('proofs_of_delivery', {
  id: id(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .references(() => shipments.id),
  routeStopId: uuid('route_stop_id').references(() => routeStops.id),
  receiverName: text('receiver_name').notNull(),
  receiverConfirmed: boolean('receiver_confirmed').notNull(),
  /** 고객과 함께 상품명·수량이 주문과 같은지 확인 */
  itemsConfirmed: boolean('items_confirmed').notNull().default(false),
  photoFileIds: jsonb('photo_file_ids').$type<string[]>().notNull().default([]),
  installationCompleted: boolean('installation_completed').notNull().default(false),
  deliveredAt: ts('delivered_at').notNull(),
  notes: text('notes'),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- claims & exceptions
export const claims = pgTable(
  'claims',
  {
    id: id(),
    code: text('code').notNull().unique(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    claimType: claimTypeEnum('claim_type').notNull(),
    damageStage: damageStageEnum('damage_stage').notNull().default('UNKNOWN'),
    description: text('description').notNull(),
    status: claimStatusEnum('status').notNull().default('OPEN'),
    createdByUserId: uuid('created_by_user_id'),
    createdByRole: text('created_by_role').notNull(),
    resolutionNote: text('resolution_note'),
    /** 처리 기한 (설정 support_sla). 넘기면 운영 예외로 올린다 */
    dueAt: ts('due_at'),
    /** 책임 주체: MERCHANT | CARRIER | CUSTOMER | UNKNOWN */
    responsibility: text('responsibility'),
    /** 처리 결과: NONE | DELIVERY_FEE_REFUND | COMPENSATION | REPAIR | EXCHANGE | RETURN */
    remedy: text('remedy'),
    compensationKrw: integer('compensation_krw').notNull().default(0),
    merchantResponse: text('merchant_response'),
    merchantRespondedAt: ts('merchant_responded_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('claims_status_idx').on(t.status), index('claims_shipment_idx').on(t.shipmentId)],
);

export const claimPhotos = pgTable(
  'claim_photos',
  {
    claimId: uuid('claim_id')
      .notNull()
      .references(() => claims.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id')
      .notNull()
      .references(() => files.id),
  },
  (t) => [primaryKey({ columns: [t.claimId, t.fileId] })],
);

export const shipmentExceptions = pgTable(
  'shipment_exceptions',
  {
    id: id(),
    shipmentId: uuid('shipment_id').references(() => shipments.id),
    type: exceptionTypeEnum('type').notNull(),
    severity: text('severity').notNull().default('MEDIUM'),
    status: text('status').notNull().default('OPEN'),
    note: text('note'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    resolvedAt: ts('resolved_at'),
  },
  (t) => [index('exceptions_status_idx').on(t.status, t.createdAt)],
);

export const customerFeedback = pgTable('customer_feedback', {
  id: id(),
  shipmentId: uuid('shipment_id')
    .notNull()
    .unique()
    .references(() => shipments.id),
  npsScore: integer('nps_score').notNull(),
  comment: text('comment'),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- notifications
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    event: text('event').notNull(),
    shipmentId: uuid('shipment_id').references(() => shipments.id),
    bookingId: uuid('booking_id'),
    recipientType: text('recipient_type').notNull(),
    channel: text('channel').notNull(),
    templateVars: jsonb('template_vars').$type<Record<string, unknown>>().notNull().default({}),
    status: notificationStatusEnum('status').notNull().default('QUEUED'),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_shipment_idx').on(t.shipmentId)],
);

export const notificationLogs = pgTable('notification_logs', {
  id: id(),
  notificationId: uuid('notification_id')
    .notNull()
    .references(() => notifications.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  channel: text('channel').notNull(),
  /** 마스킹된 수신자 (예: 010-****-1234) — 평문 저장 금지 */
  recipientMasked: text('recipient_masked').notNull(),
  status: notificationStatusEnum('status').notNull(),
  providerMessageId: text('provider_message_id'),
  renderedBody: text('rendered_body'),
  error: text('error'),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- location (ADR-005)
export const locationConsents = pgTable(
  'location_consents',
  {
    id: id(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    consentVersion: text('consent_version').notNull(),
    mode: text('mode').notNull(),
    consentedAt: ts('consented_at').notNull(),
    revokedAt: ts('revoked_at'),
  },
  (t) => [index('location_consents_driver_idx').on(t.driverId)],
);

export const driverLocations = pgTable(
  'driver_locations',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    routeId: uuid('route_id').references(() => routes.id),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    recordedAt: ts('recorded_at').notNull(),
  },
  (t) => [index('driver_locations_idx').on(t.driverId, t.recordedAt)],
);

// ---------------------------------------------------------------- governance
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    actorUserId: uuid('actor_user_id'),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    ip: text('ip'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('audit_resource_idx').on(t.resourceType, t.resourceId), index('audit_created_idx').on(t.createdAt)],
);

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  description: text('description'),
  isSample: boolean('is_sample').notNull().default(true),
  updatedAt: updatedAt(),
  updatedBy: uuid('updated_by'),
});

export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull(),
    shipmentId: uuid('shipment_id'),
    userId: uuid('user_id'),
    properties: jsonb('properties').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: ts('occurred_at').notNull().defaultNow(),
  },
  (t) => [index('analytics_name_idx').on(t.name, t.occurredAt), index('analytics_shipment_idx').on(t.shipmentId)],
);

export const retentionPolicies = pgTable('retention_policies', {
  id: id(),
  dataCategory: text('data_category').notNull().unique(),
  retentionDays: integer('retention_days').notNull(),
  action: text('action').notNull(), // ANONYMIZE | DELETE | REVIEW
  legalBasisNote: text('legal_basis_note').notNull(),
  needsLegalReview: boolean('needs_legal_review').notNull().default(true),
});

export const privacyRequests = pgTable('privacy_requests', {
  id: id(),
  customerId: uuid('customer_id')
    .notNull()
    .references(() => customers.id),
  requestType: text('request_type').notNull(), // DELETE | ACCESS | CORRECT
  status: text('status').notNull().default('PENDING'), // PENDING | ON_HOLD | COMPLETED | REJECTED
  holdReason: text('hold_reason'),
  requestedAt: ts('requested_at').notNull().defaultNow(),
  processedAt: ts('processed_at'),
  processedBy: uuid('processed_by'),
});

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    runAt: ts('run_at').notNull().defaultNow(),
    status: jobStatusEnum('status').notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    lockedAt: ts('locked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('jobs_pending_idx').on(t.status, t.runAt)],
);

/**
 * 귀로 집하 요청: 판매사 출고지(B 지역)의 상품을, 그 지역에 배송을 마친 차량이 돌아오는 길에 싣고 거점(A)으로 입고한다.
 * 배송 차량이 빈 차로 복귀하지 않게 하는 것이 목적이다 (route_stops.kind = PICKUP).
 */
export const inboundPickups = pgTable(
  'inbound_pickups',
  {
    id: id(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    merchantId: uuid('merchant_id')
      .notNull()
      .references(() => merchants.id),
    pickupDate: date('pickup_date', { mode: 'string' }).notNull(),
    windowStart: text('window_start').notNull(),
    windowEnd: text('window_end').notNull(),
    roadAddress: text('road_address').notNull(),
    detailEnc: text('detail_enc'),
    district: text('district').notNull(),
    zone: text('zone').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    status: pickupStatusEnum('status').notNull().default('REQUESTED'),
    failNote: text('fail_note'),
    requestedBy: uuid('requested_by'),
    pickedUpAt: ts('picked_up_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('inbound_pickups_date_idx').on(t.pickupDate, t.status),
    uniqueIndex('inbound_pickups_one_open_uq').on(t.shipmentId).where(sql`status IN ('REQUESTED','PICKED_UP')`),
  ],
);

/**
 * 기사 정산: 고객 결제 완료 시 생성, 배송일 17:00(KST)에 지급(job).
 * 배송 완료가 확인되지 않으면 ON_HOLD 로 두고 운영자가 확인한다.
 */
export const driverPayouts = pgTable(
  'driver_payouts',
  {
    id: id(),
    /** DELIVERY | PICKUP(귀로 집하) | WASTED_TRIP(헛걸음) | LATE_CANCEL(직전 취소) | EXTRA(고객이 승인한 현장 추가 작업) */
    kind: text('kind').notNull().default('DELIVERY'),
    /** kind 별 근거 id (예약 / 집하 / 현장 추가비). 같은 근거로 두 번 지급하지 않는다 */
    refId: uuid('ref_id').notNull(),
    bookingId: uuid('booking_id').references(() => bookings.id),
    paymentId: uuid('payment_id').references(() => payments.id),
    routeId: uuid('route_id')
      .notNull()
      .references(() => routes.id),
    driverId: uuid('driver_id')
      .notNull()
      .references(() => drivers.id),
    amountKrw: integer('amount_krw').notNull(),
    /** 고객 결제액과 플랫폼 수수료 (기사 화면에 그대로 공개) */
    grossKrw: integer('gross_krw').notNull().default(0),
    feeKrw: integer('fee_krw').notNull().default(0),
    payoutAt: ts('payout_at').notNull(),
    /** SCHEDULED | PAID | ON_HOLD | CANCELLED */
    status: text('status').notNull().default('SCHEDULED'),
    holdReason: text('hold_reason'),
    providerRef: text('provider_ref'),
    paidAt: ts('paid_at'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('driver_payouts_ref_uq').on(t.kind, t.refId), index('driver_payouts_booking_idx').on(t.bookingId), index('driver_payouts_due_idx').on(t.status, t.payoutAt)],
);

/**
 * 기사 대체 요청. 기사 확정 후 기사가 빠지려면 다른 기사가 같은 날짜·시간대로 넘겨받아야만 한다.
 * 넘겨받기 전까지 원래 기사가 책임지며, 고객의 날짜·시간은 바뀌지 않는다.
 * OPEN → ACCEPTED(대체 완료) | CANCELLED(요청 철회) / OPEN → ESCALATED(기한 경과, 운영자 배정 필요) → ACCEPTED
 */
export const driverReplacements = pgTable(
  'driver_replacements',
  {
    id: id(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    date: date('date', { mode: 'string' }).notNull(),
    fromDriverId: uuid('from_driver_id')
      .notNull()
      .references(() => drivers.id),
    fromRouteId: uuid('from_route_id')
      .notNull()
      .references(() => routes.id),
    toDriverId: uuid('to_driver_id').references(() => drivers.id),
    toRouteId: uuid('to_route_id').references(() => routes.id),
    status: text('status').notNull().default('OPEN'),
    reason: text('reason').notNull(),
    escalateAt: ts('escalate_at').notNull(),
    requestedBy: uuid('requested_by'),
    resolvedBy: uuid('resolved_by'),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('driver_replacements_open_uq').on(t.bookingId).where(sql`${t.status} IN ('OPEN','ESCALATED')`),
    index('driver_replacements_date_idx').on(t.date, t.status),
  ],
);

/**
 * 기사 수수료 정책 (버전 관리). 변경은 고지 기간 이후에만 효력이 생기고, 이미 확정된 운행에는 소급하지 않는다.
 * mode RATE: 건당 수수료율 / SUBSCRIPTION: 건당 수수료 0 + 월 정액 (운송주선업 허가 없이 건당 수수료를 받을 수 없게 되는 개정법 대비)
 */
export const feePolicies = pgTable(
  'fee_policies',
  {
    id: id(),
    effectiveFrom: ts('effective_from').notNull(),
    mode: text('mode').notNull().default('RATE'),
    baseRate: doublePrecision('base_rate').notNull(),
    earlyConfirmDays: integer('early_confirm_days').notNull().default(2),
    earlyConfirmDiscount: doublePrecision('early_confirm_discount').notNull().default(0),
    roundTripDiscount: doublePrecision('round_trip_discount').notNull().default(0),
    minPayPerJobKrw: integer('min_pay_per_job_krw').notNull().default(0),
    minPayPerHourKrw: integer('min_pay_per_hour_krw').notNull().default(0),
    subscriptionMonthlyKrw: integer('subscription_monthly_krw').notNull().default(0),
    note: text('note'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('fee_policies_effective_idx').on(t.effectiveFrom)],
);

/**
 * 현장 추가 비용 제안. 기사는 가격표에 있는 "현장 변동 가능" 항목과 수량만 고를 수 있고 금액은 서버가 계산한다.
 * 고객이 화면에서 승인하기 전에는 청구되지 않는다. PROPOSED → APPROVED | REJECTED
 */
export const extraCharges = pgTable(
  'extra_charges',
  {
    id: id(),
    bookingId: uuid('booking_id')
      .notNull()
      .references(() => bookings.id),
    routeStopId: uuid('route_stop_id')
      .notNull()
      .references(() => routeStops.id),
    ruleCode: text('rule_code').notNull(),
    label: text('label').notNull(),
    quantity: integer('quantity').notNull(),
    amountKrw: integer('amount_krw').notNull(),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('PROPOSED'),
    paymentId: uuid('payment_id').references(() => payments.id),
    createdBy: uuid('created_by'),
    decidedAt: ts('decided_at'),
    createdAt: createdAt(),
  },
  (t) => [index('extra_charges_booking_idx').on(t.bookingId), uniqueIndex('extra_charges_open_uq').on(t.routeStopId, t.ruleCode).where(sql`${t.status} IN ('PROPOSED','APPROVED')`)],
);

/** 고객 반품 요청. 비용 부담 주체와 금액은 요청 화면에서 먼저 보여준 값을 그대로 저장한다 */
export const returnRequests = pgTable(
  'return_requests',
  {
    id: id(),
    code: text('code').notNull().unique(),
    shipmentId: uuid('shipment_id')
      .notNull()
      .references(() => shipments.id),
    bookingId: uuid('booking_id').references(() => bookings.id),
    /** CHANGE_OF_MIND | DEFECT | WRONG_ITEM | DAMAGED */
    reason: text('reason').notNull(),
    description: text('description'),
    /** CUSTOMER | SELLER_OR_CARRIER */
    costBearer: text('cost_bearer').notNull(),
    customerFeeKrw: integer('customer_fee_krw').notNull(),
    desiredPickupDate: date('desired_pickup_date', { mode: 'string' }),
    /** REQUESTED | COMPLETED | REJECTED */
    status: text('status').notNull().default('REQUESTED'),
    refundedDeliveryKrw: integer('refunded_delivery_krw').notNull().default(0),
    createdByRole: text('created_by_role').notNull(),
    createdAt: createdAt(),
    completedAt: ts('completed_at'),
  },
  (t) => [uniqueIndex('return_requests_open_uq').on(t.shipmentId).where(sql`${t.status} = 'REQUESTED'`)],
);

/** 문의 (고객·기사·판매사 → 운영팀). 답변 기한을 넘기면 운영 예외로 올린다 */
export const supportTickets = pgTable(
  'support_tickets',
  {
    id: id(),
    code: text('code').notNull().unique(),
    shipmentId: uuid('shipment_id').references(() => shipments.id),
    merchantId: uuid('merchant_id').references(() => merchants.id),
    driverId: uuid('driver_id').references(() => drivers.id),
    /** CUSTOMER | DRIVER | MERCHANT */
    requester: text('requester').notNull(),
    category: text('category').notNull(),
    /** OPEN(답변 대기) | ANSWERED | CLOSED */
    status: text('status').notNull().default('OPEN'),
    dueAt: ts('due_at').notNull(),
    firstRespondedAt: ts('first_responded_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('support_tickets_status_idx').on(t.status, t.dueAt), index('support_tickets_shipment_idx').on(t.shipmentId)],
);

export const supportMessages = pgTable(
  'support_messages',
  {
    id: id(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => supportTickets.id, { onDelete: 'cascade' }),
    /** CUSTOMER | DRIVER | MERCHANT | STAFF */
    author: text('author').notNull(),
    authorUserId: uuid('author_user_id'),
    body: text('body').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('support_messages_ticket_idx').on(t.ticketId, t.createdAt)],
);

export type ShipmentStatus = (typeof shipmentStatusEnum.enumValues)[number];
export type Role = (typeof roleEnum.enumValues)[number];
export type EtaConfidence = (typeof etaConfidenceEnum.enumValues)[number];
export type FailReason = (typeof failReasonEnum.enumValues)[number];
export type ClaimType = (typeof claimTypeEnum.enumValues)[number];
export type ClaimStatus = (typeof claimStatusEnum.enumValues)[number];
export type ExceptionType = (typeof exceptionTypeEnum.enumValues)[number];
