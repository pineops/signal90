import { sql } from "drizzle-orm";
import { liveDb } from "@/db/client";
import { withTimeout } from "../timeout";

export const dynamic = "force-dynamic";

/**
 * Whether a scheduled job finished in the last five minutes. Several run every minute (src/jobs/schedule.ts), and
 * only the worker runs them. The database's clock is used on both sides, since it also stamps the finished jobs.
 */
async function workerRunning(): Promise<boolean> {
  const { rows } = await liveDb.execute<{ ok: boolean }>(sql`
    select exists (
      select 1 from pgboss.queue q
      where q.name like 'tick.%' and exists (
        select 1 from pgboss.job j
        where j.name = q.name and j.state = 'completed' and j.completed_on > now() - interval '5 minutes'
      )
    ) as ok`);
  return rows[0].ok;
}

/**
 * For an uptime monitor (owner decision 2026-12-26): 200 while the worker runs its scheduled jobs, 503 when it has
 * stopped or the database does not answer. Public, so it says nothing else. Apart from /api/health on purpose: that
 * one is the web container's own health check, and a stopped worker must not take the site down.
 */
export async function GET(): Promise<Response> {
  const ok = await withTimeout(workerRunning()).catch(() => false);
  return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
