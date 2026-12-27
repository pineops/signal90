import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { useTestDb } from "../setup/test-db";
import { closeDb, db as appDb, liveDb } from "@/db/client";
import { GET } from "@/app/api/health/worker/route";

describe("/api/health/worker", () => {
  const get = useTestDb();
  beforeAll(() => {
    process.env.DATABASE_URL = get().url;
  });
  afterAll(async () => {
    await closeDb(appDb).catch(() => {});
    await closeDb(liveDb).catch(() => {});
  });
  beforeEach(async () => {
    await get().db.execute(sql`delete from pgboss.job`);
  });

  /** A job of `queue` that ended `minutes` ago (still running when null), as the worker leaves it. */
  const job = (queue: string, state: "completed" | "failed" | "active", minutes: number | null) =>
    get().db.execute(sql`insert into pgboss.job (name, state, completed_on) values (${queue}, ${state}::pgboss.job_state, now() - make_interval(mins => ${minutes}::int))`);

  const answer = async () => {
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    return { status: res.status, body: await res.json() };
  };
  const OK = { status: 200, body: { status: "ok" } };
  const DOWN = { status: 503, body: { status: "unavailable" } };

  test("ok while a scheduled job finished in the last five minutes, and says nothing else", async () => {
    await job("tick.alert-retry", "completed", 2);
    expect(await answer()).toEqual(OK);
  });

  test("unavailable when the last scheduled job finished longer ago, or none ever did", async () => {
    expect(await answer()).toEqual(DOWN);
    await job("tick.alert-retry", "completed", 6);
    expect(await answer()).toEqual(DOWN);
  });

  test("a job still running, a failed one and a finished email do not count", async () => {
    await job("tick.alert-retry", "active", null);
    await job("tick.alert-retry", "failed", 1);
    await job("email.send", "completed", 1);
    expect(await answer()).toEqual(DOWN);
  });

  test("unavailable when the database does not answer, without the error's details", async () => {
    const url = process.env.DATABASE_URL!;
    await closeDb(liveDb).catch(() => {});
    // Port 1 refuses at once.
    process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:1/test";
    try {
      expect(await answer()).toEqual(DOWN);
    } finally {
      await closeDb(liveDb).catch(() => {});
      process.env.DATABASE_URL = url;
    }
  });
});
