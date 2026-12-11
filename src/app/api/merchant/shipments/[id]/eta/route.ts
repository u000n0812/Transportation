import { z } from 'zod';
import { apiRoute } from '@/server/http/api';
import { EtaUpdateSchema, previewEtaImpact, updateInboundEta } from '@/server/modules/inbound/inbound.service';

/** 입고예정일(ETA) 변경. preview=true 이면 저장하지 않고 예약 영향만 분석한다 */
const Body = EtaUpdateSchema.extend({ preview: z.boolean().optional() });
export const POST = apiRoute<z.infer<typeof Body>, undefined, { id: string }>({ permission: 'inbound.manage', body: Body }, async ({ actor, body, params }) =>
  body.preview ? previewEtaImpact(actor, params.id, body.eta, body.confidence) : updateInboundEta(actor, params.id, body),
);
