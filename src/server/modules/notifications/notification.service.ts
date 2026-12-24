import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { customers, merchants, notificationLogs, notifications, shipments } from '../../db/schema';
import { decryptPII } from '../../lib/crypto';
import { maskPhone } from '../../lib/mask';
import { randomToken } from '../../lib/crypto';

export const NOTIFICATION_EVENTS = [
  'BOOKING_AVAILABLE',
  'BOOKING_CONFIRMED',
  'BOOKING_CHANGED',
  'PAYMENT_CONFIRMED',
  'DAY_BEFORE_DELIVERY',
  'DRIVER_ASSIGNED',
  'OUT_FOR_DELIVERY',
  'ETA_UPDATED',
  'DELIVERED',
  'DELIVERY_FAILED',
  'CLAIM_UPDATED',
  'INBOUND_DAMAGED',
  'DRIVER_CONFIRMED',
  'PAYMENT_EXPIRED',
  'DRIVER_CHANGED',
  'RETURN_UPDATED',
  'SUPPORT_REPLIED',
  'EXTRA_CHARGE',
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];
export type Channel = 'SMS' | 'KAKAO' | 'PUSH' | 'EMAIL';

/** 알림 provider 추상화 (ADR-004). 실서비스 후보: 카카오 알림톡, SMS 발송 대행사 */
export interface NotificationProvider {
  readonly name: string;
  sendSMS(to: string, body: string): Promise<{ messageId: string }>;
  sendKakao(to: string, templateCode: string, body: string): Promise<{ messageId: string }>;
  sendPush(userId: string, body: string): Promise<{ messageId: string }>;
  sendEmail(to: string, subject: string, body: string): Promise<{ messageId: string }>;
}

/** 실제 발송 없이 notification_logs 에만 기록 */
export class MockNotificationProvider implements NotificationProvider {
  readonly name = 'mock';
  async sendSMS() {
    return { messageId: 'mock_sms_' + randomToken(8) };
  }
  async sendKakao() {
    return { messageId: 'mock_kakao_' + randomToken(8) };
  }
  async sendPush() {
    return { messageId: 'mock_push_' + randomToken(8) };
  }
  async sendEmail() {
    return { messageId: 'mock_email_' + randomToken(8) };
  }
}

export const notificationProvider: NotificationProvider = new MockNotificationProvider();

const TEMPLATES: Record<NotificationEvent, (v: Record<string, unknown>) => string> = {
  BOOKING_AVAILABLE: (v) => `[BigSlot] ${v.code} 배송 예약이 가능합니다. 원하는 날짜/시간대를 선택해 주세요.`,
  BOOKING_CONFIRMED: (v) => `[BigSlot] ${v.code} 배송 예약 확정: ${v.date} ${v.window}`,
  BOOKING_CHANGED: (v) => `[BigSlot] ${v.code} 배송 예약 변경 안내: ${v.message ?? ''}`,
  PAYMENT_CONFIRMED: (v) => `[BigSlot] ${v.code} 결제 완료 (${v.amount}원)`,
  DAY_BEFORE_DELIVERY: (v) => `[BigSlot] 내일 ${v.window} ${v.code} 배송 예정입니다.`,
  DRIVER_ASSIGNED: (v) => `[BigSlot] ${v.code} 배송 기사 배정 완료. 예상 도착 ${v.eta ?? '-'}`,
  OUT_FOR_DELIVERY: (v) => `[BigSlot] ${v.code} 배송 출발. 예상 도착 ${v.eta ?? '-'}`,
  ETA_UPDATED: (v) => `[BigSlot] ${v.code} 도착 예정 시간이 변경되었습니다: ${v.eta ?? v.message ?? '-'}`,
  DELIVERED: (v) => `[BigSlot] ${v.code} 배송이 완료되었습니다. 문제가 있으면 접수해 주세요.`,
  DELIVERY_FAILED: (v) => `[BigSlot] ${v.code} 배송하지 못했습니다(${v.reason ?? ''}). ${v.refund ?? ''} 거점에 다시 입고되면 새 날짜를 고르실 수 있습니다.`,
  CLAIM_UPDATED: (v) => `[BigSlot] ${v.code} 클레임 상태: ${v.status}`,
  INBOUND_DAMAGED: (v) => `[BigSlot] ${v.code} 입고 검수 중 ${v.problem ?? '파손'}이(가) 확인되었습니다. 확인 부탁드립니다.`,
  DRIVER_CONFIRMED: (v) => `[BigSlot] ${v.code} 기사·차량이 확정되었습니다 (${v.date} ${v.window}). ${v.due} 까지 결제하시면 이 일정으로 확정됩니다.`,
  DRIVER_CHANGED: (v) => `[BigSlot] ${v.code} 담당 기사가 변경되었습니다. 받으시는 날짜·시간(${v.date} ${v.window})은 그대로입니다.`,
  RETURN_UPDATED: (v) => `[BigSlot] ${v.code} 반품 안내: ${v.message ?? ''}`,
  SUPPORT_REPLIED: (v) => `[BigSlot] ${v.code} 문의(${v.ticket})에 답변이 등록되었습니다. 예약 링크에서 확인해 주세요.`,
  EXTRA_CHARGE: (v) => `[BigSlot] ${v.code} 현장 추가 작업 확인 요청: ${v.label} ${v.amount}원. 승인하지 않으면 청구되지 않습니다.`,
  PAYMENT_EXPIRED: (v) => `[BigSlot] ${v.code} 결제 기한이 지나 예약 신청이 취소되었습니다. 다시 날짜를 선택해 주세요.`,
};

/**
 * 알림 생성 + 발송 기록.
 * MVP 는 mock provider 가 외부 호출 없이 동기적으로 "발송"하므로 업무 트랜잭션 내에서 기록한다.
 * 실 provider 연동 시에는 notifications(QUEUED) 만 트랜잭션에 기록하고 jobs 워커가 발송한다 (outbox 패턴).
 */
export async function notify(
  db: DbOrTx,
  event: NotificationEvent,
  args: { shipmentId: string; bookingId?: string | null; recipient?: 'CUSTOMER' | 'MERCHANT'; vars?: Record<string, unknown> },
): Promise<void> {
  const [s] = await db
    .select({ code: shipments.code, phoneEnc: customers.phoneEnc, merchantEmail: merchants.contactEmail })
    .from(shipments)
    .innerJoin(customers, eq(customers.id, shipments.customerId))
    .innerJoin(merchants, eq(merchants.id, shipments.merchantId))
    .where(eq(shipments.id, args.shipmentId));
  if (!s) return;
  const recipientType = args.recipient ?? 'CUSTOMER';
  const vars = { code: s.code, ...(args.vars ?? {}) };
  const body = TEMPLATES[event](vars);
  const channel: Channel = recipientType === 'CUSTOMER' ? 'KAKAO' : 'EMAIL';
  const [n] = await db
    .insert(notifications)
    .values({ event, shipmentId: args.shipmentId, bookingId: args.bookingId ?? null, recipientType, channel, templateVars: vars, status: 'QUEUED' })
    .returning();
  let recipientMasked = '-';
  try {
    let messageId: string;
    if (recipientType === 'CUSTOMER') {
      const phone = decryptPII(s.phoneEnc);
      recipientMasked = maskPhone(phone);
      if (!phone) throw new Error('수신 번호 없음(익명화 또는 미입력)');
      messageId = (await notificationProvider.sendKakao(phone, event, body)).messageId;
    } else {
      recipientMasked = s.merchantEmail ? s.merchantEmail.replace(/^(.).*(@.*)$/, '$1***$2') : '-';
      messageId = (await notificationProvider.sendEmail(s.merchantEmail ?? '', event, body)).messageId;
    }
    await db.insert(notificationLogs).values({ notificationId: n!.id, provider: notificationProvider.name, channel, recipientMasked, status: 'SENT', providerMessageId: messageId, renderedBody: body });
    await db.update(notifications).set({ status: 'SENT' }).where(eq(notifications.id, n!.id));
  } catch (e) {
    await db.insert(notificationLogs).values({ notificationId: n!.id, provider: notificationProvider.name, channel, recipientMasked, status: 'FAILED', error: String(e instanceof Error ? e.message : e), renderedBody: body });
    await db.update(notifications).set({ status: 'FAILED' }).where(eq(notifications.id, n!.id));
  }
}
