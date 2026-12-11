import { jsonError, jsonOk } from '@/server/http/api';
import { handlePaymentWebhook } from '@/server/modules/payments/payment.service';

/** PG webhook (서명 검증 + event id 중복 제거). 세션/Origin 검사를 하지 않는다 */
export async function POST(req: Request) {
  try {
    const raw = await req.text();
    return jsonOk(await handlePaymentWebhook(raw, req.headers));
  } catch (e) {
    return jsonError(e);
  }
}
