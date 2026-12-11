import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, AddressSchema, saveAddress } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, address: AddressSchema });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, ip }) => saveAddress(body.access, user, body.address, ip));
