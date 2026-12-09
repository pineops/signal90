import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, notInArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments, jobPositions } from "@/db/schema";
import { signUp } from "@/domain/assignments/signup";
import { ValidationError } from "@/domain/errors";
import { updateJob } from "@/domain/jobs/jobs";

describe("a headcount change and a sign-up at the same time", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "plock");
  });

  test("a headcount-only change waits for a sign-up in progress and then refuses to drop below the seats held", async () => {
    const { db } = get();
    const { job, positionId } = await f.mkJob({ count: 2 });
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    const first = await f.person();
    await f.run((tx) => signUp(first, tx, positionId, { warningVersion: 1, now }));
    const second = await f.person();

    let signedUp!: () => void;
    const reached = new Promise<void>((resolve) => (signedUp = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // The second sign-up holds the job lock, uncommitted, until the gate opens.
    const signing = db.transaction(async (tx) => {
      await signUp(second, tx, positionId, { warningVersion: 1, now });
      signedUp();
      await gate;
    });
    await reached;
    const shrinking = db.transaction((tx) => updateJob(f.coord, tx, job.id, { positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }] }, "one"));
    const outcome = shrinking.then(
      () => "saved",
      (e: unknown) => e,
    );
    // The change waits on the job row instead of reading the seats around the sign-up in progress.
    // Opens the gate and lets both transactions finish even if the wait fails, so no connection is left held.
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([signing, outcome]);
    }
    await signing;
    expect(await outcome).toBeInstanceOf(ValidationError);
    expect(((await outcome) as ValidationError).message).toBe("A position cannot hold fewer spots than it has sign-ups.");
    const [position] = await db.select().from(jobPositions).where(eq(jobPositions.id, positionId));
    const held = await db.select().from(assignments).where(and(eq(assignments.jobPositionId, positionId), notInArray(assignments.status, ["canceled", "removed"])));
    expect(position.count).toBe(2);
    expect(held).toHaveLength(2);
  });
});
