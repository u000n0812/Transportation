import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { AccessSchema, saveSiteConditions, SiteConditionsSchema } from '@/server/modules/booking/booking.service';

const Body = z.object({ access: AccessSchema, site: SiteConditionsSchema });
export const POST = apiRoute({ auth: 'optional', body: Body }, async ({ body, user, ip }) => saveSiteConditions(body.access, user, body.site, ip));
