import { sql } from 'drizzle-orm';
import { getDb } from '@/server/db/client';
import { env } from '@/server/config/env';

export const dynamic = 'force-dynamic';

export async function GET() {
  const started = Date.now();
  try {
    await getDb().execute(sql`SELECT 1`);
    const e = env();
    return Response.json({
      ok: true,
      data: {
        status: 'ok',
        db: 'ok',
        latencyMs: Date.now() - started,
        env: e.APP_ENV,
        providers: { map: e.MAP_PROVIDER, payment: e.PAYMENT_PROVIDER, notification: e.NOTIFICATION_PROVIDER, storage: e.STORAGE_PROVIDER, routing: e.ROUTING_PROVIDER, location: e.LOCATION_TRACKING_MODE },
      },
    });
  } catch {
    return Response.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'database unavailable' } }, { status: 503 });
  }
}
