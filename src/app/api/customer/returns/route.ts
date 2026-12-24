import { apiRoute } from '@/server/http/api';
import { AccessSchema } from '@/server/modules/booking/booking.service';
import { requestReturn, ReturnRequestSchema } from '@/server/modules/returns/return.service';

const Body = ReturnRequestSchema.extend({ access: AccessSchema });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, ip }) => {
  const r = await requestReturn(body.access, user, body, ip);
  return { code: r.code, customerFeeKrw: r.customerFeeKrw };
});
