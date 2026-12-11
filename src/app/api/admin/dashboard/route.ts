import { apiRoute } from '@/server/http/api';
import { getKpis, getTodayCards } from '@/server/modules/kpi/kpi.service';

export const GET = apiRoute({ permission: 'admin.dashboard' }, async () => ({ cards: await getTodayCards(), kpis: await getKpis() }));
