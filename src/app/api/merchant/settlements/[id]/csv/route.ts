import { apiRoute } from '@/server/http/api';
import { settlementCsv } from '@/server/modules/settlements/settlement.service';

export const GET = apiRoute<undefined, undefined, { id: string }>({ permission: 'merchant.settlement.read' }, async ({ actor, params }) => {
  const { filename, csv } = await settlementCsv(actor, params.id);
  return new Response('﻿' + csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` } });
});
