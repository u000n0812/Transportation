import { apiRoute } from '@/server/http/api';
import { reissueBookingLink } from '@/server/modules/merchants/merchant.service';

export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'merchant.order.write' }, async ({ actor, params }) => reissueBookingLink(actor, params.id));
