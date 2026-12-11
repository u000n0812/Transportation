import { apiRoute } from '@/server/http/api';
import { listReturns } from '@/server/modules/returns/return.service';

/** 반품 목록: 운영자 전체, 판매사 본인 */
export const GET = apiRoute({ permission: ['return.manage', 'merchant.return.request'] }, async ({ actor }) => listReturns(actor));
