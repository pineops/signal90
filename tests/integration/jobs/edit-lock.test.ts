import { beforeAll, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { setupFixture } from "../assignments/helpers";
import { allowLongTransaction, closeDb, createDb, type Tx } from "@/db/client";
import { jobs } from "@/db/schema";
import { ValidationError } from "@/domain/errors";
import { cancelJob, updateJob } from "@/domain/jobs/jobs";

describe("an edit holds the detail while it saves", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "elk");
  });

  test("an edit that lands while the detail is being canceled waits, then refuses instead of saving onto it", async () => {
    const { db } = get();
    const { job } = await f.mkJob();
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const cancel = db.transaction(async (tx: Tx) => {
      await cancelJob(f.coord, tx, job.id, "Rained out");
      reached();
      await gate;
    });
    await holding;
    const edit = db.transaction((tx) => updateJob(f.coord, tx, job.id, { description: "Bring a radio" }, "one")).then(
      () => null,
      (e: unknown) => e,
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await cancel;
    }
    expect(await edit).toEqual(new ValidationError("A canceled or declined job cannot be changed."));
    const [row] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(row.state).toBe("canceled");
    expect(row.description).toBeNull();
  });
});

describe("database time limits on the app's connections", () => {
  const get = useTestDb();

  test("a transaction ended for sitting idle fails on its own and the process keeps running", async () => {
    const app = createDb(get().url, { appLimits: true });
    try {
      const stuck = app.transaction(async (tx) => {
        await tx.execute(sql`set local idle_in_transaction_session_timeout = 300`);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        await tx.execute(sql`select 1`);
      });
      await expect(stuck).rejects.toThrow();
      // The pool opens a fresh connection for the next query.
      expect((await app.execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
    } finally {
      await closeDb(app);
    }
  });

  test("the app's pool gives up on a held row after 10 seconds and ends a stuck transaction after 2 minutes; others keep the defaults", async () => {
    const setting = async (db: ReturnType<typeof createDb>, name: string) => ((await db.execute(sql.raw(`show ${name}`))).rows[0] as Record<string, string>)[name];
    const app = createDb(get().url, { appLimits: true });
    const plain = createDb(get().url);
    try {
      expect(await setting(app, "lock_timeout")).toBe("10s");
      expect(await setting(app, "idle_in_transaction_session_timeout")).toBe("2min");
      expect(await setting(app, "statement_timeout")).toBe("0");
      expect(await setting(plain, "lock_timeout")).toBe("0");
      expect(await setting(plain, "idle_in_transaction_session_timeout")).toBe("0");

      // A print or an export that works between queries for longer lifts the limit for its own transaction only.
      const inside = await app.transaction(async (tx) => {
        await allowLongTransaction(tx);
        return ((await tx.execute(sql`show idle_in_transaction_session_timeout`)).rows[0] as Record<string, string>).idle_in_transaction_session_timeout;
      });
      expect(inside).toBe("0");
      expect(await setting(app, "idle_in_transaction_session_timeout")).toBe("2min");
    } finally {
      await closeDb(app);
      await closeDb(plain);
    }
  });
});
