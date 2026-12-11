import { apiRoute } from '@/server/http/api';
import { createException, CreateExceptionSchema, exceptionBoard } from '@/server/modules/exceptions/exception.service';

export const GET = apiRoute({ permission: 'shipment.read_all' }, async () => exceptionBoard());
export const POST = apiRoute({ permission: 'shipment.read_all', body: CreateExceptionSchema }, async ({ actor, body }) => createException(actor, body));
