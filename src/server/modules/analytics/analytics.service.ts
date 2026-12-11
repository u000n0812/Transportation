import { getDb, type DbOrTx } from '../../db/client';
import { analyticsEvents } from '../../db/schema';
import { logger } from '../../lib/logger';

/** 실증 가설 측정용 제품 분석 이벤트 (ANALYTICS_PROVIDER=db) */
export const ANALYTICS_EVENTS = [
  'merchant_order_created',
  'booking_link_issued',
  'booking_link_opened',
  'address_entered',
  'site_conditions_completed',
  'slot_list_viewed',
  'slot_selected',
  'quote_viewed',
  'booking_started',
  'booking_completed',
  'booking_failed_capacity',
  'booking_rescheduled',
  'booking_cancelled',
  'payment_confirmed',
  'delivery_started',
  'delivery_completed',
  'delivery_failed',
  'claim_created',
  'feedback_submitted',
  'return_picked_up',
] as const;
export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

export interface AnalyticsProvider {
  track(name: AnalyticsEventName, props: { shipmentId?: string | null; userId?: string | null; properties?: Record<string, unknown> }, db?: DbOrTx): Promise<void>;
}

export class DbAnalyticsProvider implements AnalyticsProvider {
  async track(name: AnalyticsEventName, p: { shipmentId?: string | null; userId?: string | null; properties?: Record<string, unknown> }, db: DbOrTx = getDb()) {
    try {
      await db.insert(analyticsEvents).values({ name, shipmentId: p.shipmentId ?? null, userId: p.userId ?? null, properties: p.properties ?? {} });
    } catch (e) {
      // 이벤트가 업무 트랜잭션과 같은 tx 로 기록되므로 실패를 숨기지 않고 상위로 전파한다 (KPI 누락 방지)
      logger.warn('analytics track failed', { name, err: String(e) });
      throw e;
    }
  }
}

export const analytics: AnalyticsProvider = new DbAnalyticsProvider();
