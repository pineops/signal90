import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../setup/test-db";
import { sessionCookie } from "./api/helpers";
import { makeUser } from "./users/helpers";
import { eq } from "drizzle-orm";
import { closeDb, db as appDb, dbFor, liveDb } from "@/db/client";
import { sessions } from "@/db/schema";
import { GET } from "@/app/api/health/route";

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address() as { port: number };
  await new Promise<void>((r) => srv.close(() => r()));
  return port;
}

const health = (cookie?: string) => GET(new Request("http://localhost/api/health", cookie ? { headers: { cookie } } : {}));

describe("/api/health", () => {
  const get = useTestDb();
  beforeAll(() => {
    process.env.DATABASE_URL = get().url;
  });
  afterAll(async () => {
    await closeDb(appDb).catch(() => {});
    await closeDb(liveDb).catch(() => {});
  });

  test("signed out: 200 with the database and the queue only, never the app mode or training (owner decision 2026-12-21)", async () => {
    const res = await health();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok", database: "ok", queue: "ok" });
  });

  test("a staging site says so to anyone, so screenshot tools can tell demo data from a live site", async () => {
    process.env.APP_ENV = "staging";
    try {
      expect(await (await health()).json()).toEqual({ status: "ok", appEnv: "staging", database: "ok", queue: "ok" });
    } finally {
      process.env.APP_ENV = "production";
    }
  });

  test("a signed-in coordinator or admin also sees APP_ENV and the training database; anyone else does not", async () => {
    const { db } = get();
    for (const role of ["coordinator", "admin"] as const) {
      const u = await makeUser(db, role, `health-${role}@example.test`);
      expect(await (await health(await sessionCookie(db, u.actor.userId))).json(), role).toEqual({ status: "ok", appEnv: "production", database: "ok", queue: "ok", training: "off" });
    }
    const deputy = await makeUser(db, "personnel", "health-deputy@example.test");
    expect(await (await health(await sessionCookie(db, deputy.actor.userId))).json()).toEqual({ status: "ok", database: "ok", queue: "ok" });
    expect(await (await health("better-auth.session_token=not-a-session")).json()).toEqual({ status: "ok", database: "ok", queue: "ok" });
  });

  test("a coordinator practicing in training still sees the training database reported as down", async () => {
    const { db } = get();
    const u = await makeUser(db, "coordinator", "health-practice@example.test");
    const cookie = await sessionCookie(db, u.actor.userId);
    await db.update(sessions).set({ mode: "training", practiceRole: "deputy" }).where(eq(sessions.userId, u.actor.userId));
    process.env.TRAINING_DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${await closedPort()}/training`;
    try {
      expect(await (await health(cookie)).json()).toEqual({ status: "ok", appEnv: "production", database: "ok", queue: "ok", training: "down" });
    } finally {
      await closeDb(dbFor("training")).catch(() => {});
      delete process.env.TRAINING_DATABASE_URL;
    }
  });

  test("503 when the database is down, without the error's details", async () => {
    const url = process.env.DATABASE_URL!;
    process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${await closedPort()}/test`;
    try {
      const res = await health();
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body).toEqual({ status: "unavailable", database: "down", queue: "down" });
      expect(JSON.stringify(body)).not.toMatch(/ECONNREFUSED|postgres:/);
    } finally {
      await closeDb(liveDb).catch(() => {});
      process.env.DATABASE_URL = url;
    }
  });
});
