import { describe, expect, test } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { outcomeWhileLocked } from "../../setup/lock-wait";
import { auditLog, jobWatches } from "@/db/schema";
import { unwatchJob, watchJob, type JobWatch } from "@/domain/assignments/signup";
import { setupFixture } from "./helpers";

describe("watching a detail twice at once", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("makes one watch, returned to both, and one unwatch ends it", async () => {
    const f = await setupFixture(get().db, "wr");
    const { job } = await f.mkJob();
    const who = await f.person();
    let first: JobWatch | undefined;
    let second: JobWatch | undefined;
    const outcome = await outcomeWhileLocked(
      get().db,
      async (tx) => { first = await watchJob(who, tx, job.id); },
      async () => { second = await f.run((tx) => watchJob(who, tx, job.id)); },
    );
    expect(outcome).toBe("waited");
    expect(second?.id).toBe(first?.id);
    const open = () => get().db.select().from(jobWatches).where(and(eq(jobWatches.userId, who.userId), isNull(jobWatches.endedAt)));
    expect(await open()).toHaveLength(1);
    expect(await get().db.select().from(auditLog).where(and(eq(auditLog.actorUserId, who.userId), eq(auditLog.action, "job.watch")))).toHaveLength(1);
    expect((await f.run((tx) => unwatchJob(who, tx, job.id)))?.endedAt).toBeInstanceOf(Date);
    expect(await open()).toEqual([]);
  });

  test("the unwatch audit keeps the watch as it was before it ended", async () => {
    const f = await setupFixture(get().db, "wu");
    const { job } = await f.mkJob();
    const who = await f.person();
    const watched = await f.run((tx) => watchJob(who, tx, job.id));
    await f.run((tx) => unwatchJob(who, tx, job.id, new Date(watched.updatedAt.getTime() + 60_000)));
    const [entry] = await get().db.select().from(auditLog).where(and(eq(auditLog.actorUserId, who.userId), eq(auditLog.action, "job.unwatch")));
    const before = entry.before as { endedAt: string | null; updatedAt: string };
    expect(before.endedAt).toBeNull();
    expect(new Date(before.updatedAt).getTime()).toBe(watched.updatedAt.getTime());
  });
});
