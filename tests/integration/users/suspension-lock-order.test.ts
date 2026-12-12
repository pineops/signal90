import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments } from "@/db/schema";
import { assignPerson } from "@/domain/assignments/coordinator";
import { lockUser } from "@/domain/assignments/signup";
import { suspendUser } from "@/domain/users/suspension";

describe("a suspension that removes sign-ups, racing an assignment", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "slo");
  });

  test("takes the person's lock before their row, as assigning does, so neither deadlocks and the new sign-up is removed", async () => {
    const { db } = get();
    const deputy = await f.person();
    const { job, positionId } = await f.mkJob();
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    let suspension: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      // The assignment holds the person's lock (its first step) while the suspension starts and waits.
      await lockUser(tx, deputy.userId);
      suspension = f.run((t2) => suspendUser(f.coord, t2, deputy.userId, { reason: "Pending review", until: null, removeFutureAssignments: true })).then(
        () => "suspended",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await assignPerson(f.coord, tx, positionId, deputy.userId, { notify: false, now });
    });
    expect(await suspension).toBe("suspended");
    const rows = await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.userId, deputy.userId));
    expect(rows.map((r) => r.s)).toEqual(["removed"]);
  });
});
