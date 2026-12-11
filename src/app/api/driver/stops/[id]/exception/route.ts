import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { reportFieldException } from '@/server/modules/driver/driver.service';
import type { ExceptionType } from '@/server/db/schema';

const Body = z.object({
  type: z.enum(['ELEVATOR_OUT_OF_ORDER', 'EXTRA_STAIRS_WORK', 'PARKING_UNAVAILABLE', 'VEHICLE_ACCESS_BLOCKED', 'ITEM_LARGER_THAN_VEHICLE', 'INSTALLER_SHORTAGE', 'DELIVERY_DELAY', 'PARTIAL_DELIVERY', 'PARTIAL_DAMAGE', 'OTHER']),
  note: z.string().trim().max(500).nullable().optional(),
});
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'driver.route.execute', body: Body }, async ({ actor, body, params }) =>
  reportFieldException(actor, params.id, body.type as ExceptionType, body.note ?? null),
);
