import { apiRoute } from '@/server/http/api';
import { confirmRequestByOps } from '@/server/modules/trips/trip.service';

/** 운영자 대리 기사 확정 (기사 앱 미사용 협력 기사 등) */
export const POST = apiRoute<undefined, undefined, { id: string }>({ permission: 'dispatch.manage' }, async ({ actor, params }) => confirmRequestByOps(actor, params.id));
