import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments } from "@/db/schema";
import { assignPerson } from "@/domain/assignments/coordinator";
import { lockUser } from "@/domain/assignments/signup";
import { agencyDayKey } from "@/domain/time/agency-time";
import { deactivateUser } from "@/domain/users/users";

describe("a deactivation racing an assignment", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "dlo");
  });

  test("the row lock lets the assignment's own row check through, so neither deadlocks and the new sign-up is removed", async () => {
    const { db } = get();
    const deputy = await f.person();
    const { job, positionId } = await f.mkJob();
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    let departure: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      // The assignment holds the person's lock (its first step) while the deactivation locks their row and waits.
      await lockUser(tx, deputy.userId);
      departure = f
        .run((t2) => deactivateUser(f.coord, t2, deputy.userId, { reason: "Left the agency", lastDay: agencyDayKey(now) }, now))
        .then(
          () => "deactivated",
          (e: unknown) => e,
        );
      await waitForLockWaits(db);
      await assignPerson(f.coord, tx, positionId, deputy.userId, { notify: false, now });
    });
    expect(await departure).toBe("deactivated");
    const rows = await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.userId, deputy.userId));
    expect(rows.map((r) => r.s)).toEqual(["removed"]);
  });
});
