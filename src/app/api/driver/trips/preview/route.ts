import { apiRoute } from '@/server/http/api';
import { previewTrip, TripInputSchema } from '@/server/modules/trips/trip.service';

export const POST = apiRoute({ permission: 'driver.route.execute', body: TripInputSchema }, async ({ actor, body }) => previewTrip(actor, body));
