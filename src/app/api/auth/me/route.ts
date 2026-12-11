import { apiRoute } from '@/server/http/api';

export const GET = apiRoute({ allowMfaEnrollment: true }, async ({ user }) => user);
