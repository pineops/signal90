import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { users } from "@/db/schema";
import { jobAdmin } from "@/domain/coordinator/views";
import { cancelJob } from "@/domain/jobs/jobs";
import { makeUser } from "../users/helpers";
import { HOUR, setupFixture } from "../assignments/helpers";

/** Owner decision 2026-12-03: Manage this detail shows who entered the detail and who last edited it, and when. */
describe("who entered and last edited a detail", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("shows the person who entered it, then the person who last changed it", async () => {
    const f = await setupFixture(get().db, "authors");
    const { job } = await f.mkJob();
    const [me] = await get().db.select({ name: users.name }).from(users).where(eq(users.id, f.coord.userId));
    const before = await f.run((tx) => jobAdmin(f.coord, tx, job.id));
    expect(before.authors).toEqual({ enteredBy: me.name, enteredAt: job.createdAt, editedBy: null, editedAt: null });

    const other = await makeUser(get().db, "coordinator", "authors-other@example.test");
    const at = new Date(job.startAt.getTime() - 72 * HOUR);
    await f.run((tx) => cancelJob(other.actor, tx, job.id, "Vendor called it off", { now: at }));
    const after = await f.run((tx) => jobAdmin(f.coord, tx, job.id));
    expect(after.authors).toMatchObject({ enteredBy: me.name, editedBy: other.row.name });
    expect(after.authors?.editedAt).toBeInstanceOf(Date);
  });
});
