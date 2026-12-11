import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, jobs, jobTypes, notifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { lockUser } from "@/domain/assignments/signup";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { setConfidential } from "@/domain/jobs/confidential";
import { createJob, listJobs, type JobInput } from "@/domain/jobs/jobs";
import { emit } from "@/domain/notifications/notify";
import { agencyInstant } from "@/domain/time/agency-time";
import { updateUser } from "@/domain/users/users";

const RANGE = { from: new Date("2035-01-01T00:00:00Z"), to: new Date("2035-12-31T00:00:00Z") };

describe("an assistant coordinator and confidential details", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let asst: Actor;
  let deputy: Actor;
  let typeId: string;
  let secret: typeof jobs.$inferSelect;

  const input = (extra: Partial<JobInput> = {}): JobInput => ({
    vendorId: f.vendorId,
    locationId: null,
    typeId,
    title: "Governor visit escort",
    description: "Motorcade route",
    notes: null,
    startAt: agencyInstant(2035, 7, 4, 9, 0),
    endAt: agencyInstant(2035, 7, 4, 17, 0),
    rateCents: null,
    positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
    opsPlanRequired: false,
    opsPlanDueAt: null,
    contactName: null,
    contactPhone: null,
    held: false,
    flex: null,
    ...extra,
  });
  const inboxTypes = async (userId: string) => (await get().db.select({ t: notifications.type }).from(notifications).where(eq(notifications.userId, userId))).map((r) => r.t);
  const alert = (userId: string) =>
    get().db.transaction((tx) => emit(tx, { recipients: [userId], type: "invoice.review_waiting", title: "t", body: "b", link: `/jobs/${secret.id}`, jobIds: [secret.id] }));

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "asc");
    typeId = (await db.select().from(jobTypes).limit(1))[0].id;
    asst = (await makeUser(db, "assistant_coordinator", "asc-asst@example.test")).actor;
    deputy = await f.person();
    secret = await f.run((tx) => createJob(f.coord, tx, input({ confidential: true, confidentialReason: "Dignitary protection" })));
  });

  test("an assistant sees every confidential detail and can mark one confidential", async () => {
    const rows = await f.run((tx) => listJobs(asst, tx, RANGE, 1));
    expect(rows.map((r) => r.id)).toContain(secret.id);
    const other = await f.run((tx) => createJob(f.coord, tx, input({ title: "Parade" })));
    const made = await f.run((tx) => setConfidential(asst, tx, other.id, true, "VIP"));
    expect(made.confidential).toBe(true);
  });

  test("a confidential alert reaches an assistant who is not on the detail", async () => {
    await alert(asst.userId);
    expect(await inboxTypes(asst.userId)).toContain("invoice.review_waiting");
  });

  test("a deputy not on the detail still gets no confidential alert", async () => {
    await alert(deputy.userId);
    expect(await inboxTypes(deputy.userId)).toEqual([]);
  });

  describe("turning Confidential on ends the backups, and only a coordinator or admin ends an assistant's", () => {
    const REFUSED = "A coordinator or admin turns on Confidential while an assistant coordinator is a backup on this detail.";
    let seq = 0;
    const another = async () => (await makeUser(get().db, "assistant_coordinator", `asc-backup${seq++}@example.test`)).actor;
    /** A detail with each of `people` as a backup. */
    async function withBackups(people: Actor[]) {
      const { job, positionId } = await f.mkJob();
      for (const [i, p] of people.entries()) await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "backup", backupPosition: i + 1 });
      return job;
    }
    const statuses = async (jobId: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.jobId, jobId))).map((r) => r.s);
    const isConfidential = async (jobId: string) => (await get().db.select({ c: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId)))[0].c;

    test("an assistant is refused while another assistant is a backup", async () => {
      const job = await withBackups([deputy, await another()]);
      const err = await f.run((tx) => setConfidential(asst, tx, job.id, true, "Dignitary protection")).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as Error).message).toBe(REFUSED);
      expect(await isConfidential(job.id)).toBe(false);
      expect(await statuses(job.id)).toEqual(["backup", "backup"]);
    });

    test("an assistant is refused while they are a backup themselves", async () => {
      const job = await withBackups([asst]);
      await expect(f.run((tx) => setConfidential(asst, tx, job.id, true, "Dignitary protection"))).rejects.toThrow(REFUSED);
      expect(await statuses(job.id)).toEqual(["backup"]);
    });

    test("an assistant turns it on when only deputies are backups", async () => {
      const job = await withBackups([deputy]);
      await f.run((tx) => setConfidential(asst, tx, job.id, true, "Dignitary protection"));
      expect(await isConfidential(job.id)).toBe(true);
      expect(await statuses(job.id)).toEqual(["removed"]);
    });

    test("a coordinator turns it on while an assistant is a backup", async () => {
      const job = await withBackups([await another()]);
      await f.run((tx) => setConfidential(f.coord, tx, job.id, true, "Dignitary protection"));
      expect(await statuses(job.id)).toEqual(["removed"]);
    });

    test("a backup's promotion during an assistant's toggle waits for it, so the backup ends as a deputy's", async () => {
      const { db } = get();
      const admin = (await makeUser(db, "admin", `asc-admin${seq++}@example.test`)).actor;
      const backer = await f.person();
      const job = await withBackups([backer]);
      const [row] = await db.select({ id: assignments.id }).from(assignments).where(eq(assignments.jobId, job.id));
      const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let taken!: () => void;
      const rowHeld = new Promise<void>((resolve) => (taken = resolve));
      // Another transaction holds the backup row, so the toggle waits there after its role check.
      const holder = db.transaction(async (tx) => {
        await tx.select().from(assignments).where(eq(assignments.id, row.id)).for("update");
        taken();
        await gate;
      });
      let toggle: Promise<unknown> | undefined;
      let promotion: Promise<unknown> | undefined;
      let first: unknown;
      try {
        await rowHeld;
        toggle = settle(f.run((tx) => setConfidential(asst, tx, job.id, true, "Dignitary protection")));
        await waitForLockWaits(db, 1);
        promotion = settle(db.transaction((tx) => updateUser(admin, tx, backer.userId, { role: "assistant_coordinator" })));
        first = await Promise.race([promotion.then(() => "promoted"), waitForLockWaits(db, 2, 3000).then(() => "waited")]);
      } finally {
        release();
        await Promise.allSettled([holder, toggle, promotion]);
      }
      expect(first).toBe("waited");
      expect(await Promise.all([toggle, promotion])).toEqual(["done", "done"]);
      expect(await statuses(job.id)).toEqual(["removed"]);
    });

    test("an assistant's toggle while a backup is being changed asks for a retry", async () => {
      const { db } = get();
      const backer = await f.person();
      const job = await withBackups([backer]);
      let refused: unknown;
      await db.transaction(async (tx) => {
        // A role change in progress holds the person's lock until it commits.
        await lockUser(tx, backer.userId);
        refused = await f.run((t) => setConfidential(asst, t, job.id, true, "Dignitary protection")).catch((e: unknown) => e);
      });
      expect(refused).toBeInstanceOf(ValidationError);
      expect((refused as Error).message).toBe("A backup on this detail is being changed. Try again.");
      expect(await isConfidential(job.id)).toBe(false);
      expect(await statuses(job.id)).toEqual(["backup"]);
    });
  });
});
