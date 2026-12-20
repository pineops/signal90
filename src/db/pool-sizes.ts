/**
 * The most connections each pool opens. Postgres allows max_connections in all (docker-compose.yml), and every pool
 * of every process counted at its most, with two web processes, stays under 80 percent of it
 * (tests/unit/release/connection-budget.test.ts). Each process opens each pool once per database (live and training).
 */

/** The app's pool (src/db/client.ts), in web, the worker and the release step. pg's own default. */
export const APP_POOL_MAX = 10;

/** The small pool that upload checks are written through (src/domain/files/removals.ts). */
export const OUTSIDE_POOL_MAX = 2;

/**
 * pg-boss's own pool (src/jobs/boss.ts). The worker fetches, supervises and schedules through it. Web and the release
 * step only start it: web's jobs are written through the caller's transaction, and the release step works one
 * statement at a time.
 */
export const QUEUE_POOL_MAX = { worker: 10, producer: 2 } as const;
