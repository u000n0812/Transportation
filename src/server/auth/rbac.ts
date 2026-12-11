import type { Role } from '../db/schema';

/**
 * RBAC: 역할 → 권한 매핑.
 * 실제 데이터 소유 범위(판매사 A/B, 배정 기사 등)는 각 서비스에서 추가 검사한다 (ownership check).
 */
export const PERMISSIONS = [
  'admin.dashboard',
  'shipment.read_all',
  'shipment.warehouse_transition',
  'inbound.manage',
  'dispatch.manage',
  'pricing.manage',
  'capacity.manage',
  'settings.manage',
  'fleet.manage',
  'audit.read',
  'claim.manage',
  'claim.create',
  'privacy.manage',
  'finance.export',
  'finance.settle',
  'return.manage',
  'merchant.settlement.read',
  'merchant.return.request',
  'merchant.order.read',
  'merchant.order.write',
  'merchant.product.write',
  'merchant.export',
  'driver.route.execute',
  'customer.booking',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = new Set<Permission>(PERMISSIONS);

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  ROLE_ADMIN: ALL,
  ROLE_MERCHANT: new Set<Permission>(['merchant.order.read', 'merchant.order.write', 'merchant.product.write', 'merchant.export', 'merchant.settlement.read', 'merchant.return.request', 'claim.create', 'inbound.manage']),
  ROLE_DRIVER: new Set<Permission>(['driver.route.execute', 'claim.create']),
  ROLE_CUSTOMER: new Set<Permission>(['customer.booking', 'claim.create']),
  // ---- 향후 확장 역할 (화면 미구현, 권한만 정의)
  ROLE_WAREHOUSE: new Set<Permission>(['shipment.read_all', 'shipment.warehouse_transition', 'inbound.manage', 'return.manage']),
  ROLE_INSTALLER: new Set<Permission>(['driver.route.execute', 'claim.create']),
  ROLE_SUPPORT: new Set<Permission>(['shipment.read_all', 'claim.manage', 'claim.create']),
  ROLE_FINANCE: new Set<Permission>(['admin.dashboard', 'finance.export', 'finance.settle', 'shipment.read_all']),
};

export function hasPermission(role: Role, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(perm) ?? false;
}

export const ROLE_LABELS: Record<Role, string> = {
  ROLE_CUSTOMER: '고객',
  ROLE_MERCHANT: '판매업체',
  ROLE_DRIVER: '기사',
  ROLE_ADMIN: '관리자',
  ROLE_WAREHOUSE: '창고',
  ROLE_INSTALLER: '설치기사',
  ROLE_SUPPORT: '고객지원',
  ROLE_FINANCE: '재무',
};

export const ROLE_HOME: Record<Role, string> = {
  ROLE_CUSTOMER: '/customer',
  ROLE_MERCHANT: '/merchant',
  ROLE_DRIVER: '/driver',
  ROLE_ADMIN: '/admin',
  ROLE_WAREHOUSE: '/admin',
  ROLE_INSTALLER: '/driver',
  ROLE_SUPPORT: '/admin',
  ROLE_FINANCE: '/admin',
};
