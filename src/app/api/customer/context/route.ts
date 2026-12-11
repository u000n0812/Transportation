import { apiRoute } from '@/server/http/api';
import { AccessSchema, getBookingContext } from '@/server/modules/booking/booking.service';

export const GET = apiRoute({ auth: 'optional', query: AccessSchema }, async ({ query, user }) => getBookingContext(query, user));
