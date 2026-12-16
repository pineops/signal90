import { beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { outcomeWhileLocked, waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import type { Tx } from "@/db/client";
import { assignments, jobChangeRequests, jobPositions, jobSeries, jobs, signupRequests } from "@/db/schema";
import { editDetailAction } from "@/app/(app)/coordinate/_coordinator/actions";
import type { Actor } from "@/domain/actor";
import { claimSpot } from "@/domain/assignments/backups";
import { assignPerson } from "@/domain/assignments/coordinator";
import { undoNoShow } from "@/domain/assignments/no-show";
import { lockUser, signUp } from "@/domain/assignments/signup";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { applyEdit, previewEdit, type EditPatch } from "@/domain/jobs/bulk-edit";
import { updateJob, type Job, type JobInput } from "@/domain/jobs/jobs";
import { ScheduleConflictError } from "@/domain/jobs/schedule-conflicts";
import { getSettings } from "@/domain/settings/settings";
import { agencyDateParts } from "@/domain/time/agency-time";
import { approveSignupRequest } from "@/domain/shifts/requests";
import { approveJobChange, approveRequest } from "@/domain/vendor-portal/requests";

/** The order the app locks ids in (src/domain/assignments/holder-lock.ts). */
const byId = (a: string, b: string) => Number(a > b) - Number(a < b);
const RETRY = "Someone signed up for this detail while you were saving. Try again.";

/** The detail page's series save runs as `actor` in the test's transaction `tx`, in place of a signed-in session. */
const session = vi.hoisted(() => ({ actor: null as unknown, tx: null as unknown }));
vi.mock("@/app/(app)/_personnel/result", () => ({
  act: async (fn: (actor: unknown, tx: unknown) => Promise<unknown>) => (await fn(session.actor, session.tx)) ?? { ok: true },
  actOutsideTx: vi.fn(),
}));

/**
 * A time edit moves every holder's planned times. Each person on the detail is locked before the detail, as a sign-up
 * locks them, so a holder signing up elsewhere at the same moment either waits and sees the new times or commits first
 * and is seen by the edit's conflict check: never one person on two details at once.
 */
describe("a time edit locks the people on the detail", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "ter");
  });

  const run = <T>(fn: (t: Tx) => Promise<T>) => get().db.transaction(fn);

  /** A detail 17:00-23:00 and another the same day 10:00-14:00, both open for sign-up. */
  async function pair(o: { count?: number } = {}) {
    const a = await f.mkJob({ count: o.count });
    const b = await f.mkJob();
    const [moved] = await get()
      .db.update(jobs)
      .set({ startAt: new Date(a.job.startAt.getTime() - 7 * HOUR), endAt: new Date(a.job.startAt.getTime() - 3 * HOUR) })
      .where(eq(jobs.id, b.job.id))
      .returning();
    return { a, b: { job: moved, positionId: b.positionId } };
  }

  /** Puts the person on the detail as `status`, with the detail's times as planned. */
  async function put(p: Actor, d: { job: Job; positionId: string }, status: "signed_up" | "backup" | "no_show" = "signed_up") {
    const [row] = await get()
      .db.insert(assignments)
      .values({ jobId: d.job.id, jobPositionId: d.positionId, userId: p.userId, status, plannedStartAt: d.job.startAt, plannedEndAt: d.job.endAt, ...(status === "backup" ? { backupPosition: 1 } : {}) })
      .returning();
    return row;
  }

  /** Moves the detail onto `onto`: 12:00-18:00 against its 10:00-14:00. */
  const ontoPatch = (onto: Job) => ({ startAt: new Date(onto.startAt.getTime() + 2 * HOUR), endAt: new Date(onto.endAt.getTime() + 4 * HOUR) });
  const edit = (jobId: string, patch: Partial<JobInput>) => (t: Tx) => updateJob(f.coord, t, jobId, patch, "one");
  const sign = async (p: Actor, d: { job: Job; positionId: string }) => {
    const { signupWarningVersion } = await run((t) => getSettings(t));
    return run((t) => signUp(p, t, d.positionId, { warningVersion: signupWarningVersion, now: new Date(d.job.startAt.getTime() - 48 * HOUR) }));
  };
  /** The details the person holds a spot on. */
  const holding = async (userId: string) =>
    (await get().db.select({ jobId: assignments.jobId }).from(assignments).where(and(eq(assignments.userId, userId), inArray(assignments.status, ["signed_up", "pending_short"])))).map((r) => r.jobId).sort(byId);
  const timesOf = async (jobId: string) => {
    const [row] = await get().db.select({ startAt: jobs.startAt, endAt: jobs.endAt }).from(jobs).where(eq(jobs.id, jobId));
    return row;
  };

  /** Clock times that move a 17:00-23:00 detail onto a 10:00-14:00 one the same day, as ontoPatch does. */
  const ONTO = { startTime: "12:00", endTime: "18:00" };
  const bulk = (ids: string[], patch: EditPatch = ONTO) => (t: Tx) => applyEdit(f.coord, t, ids, patch);

  /** A series of two 17:00-23:00 details on consecutive days, and a 10:00-14:00 detail on the later day. */
  async function seriesPair() {
    const first = await f.mkJob();
    const { a: later, b } = await pair();
    const [s] = await get().db.insert(jobSeries).values({ name: "Night games" }).returning();
    await get().db.update(jobs).set({ seriesId: s.id }).where(inArray(jobs.id, [first.job.id, later.job.id]));
    return { first, later, b };
  }

  /**
   * The detail page's save of this and later details (editDetailAction), in `t`: by default new clock times; `times`
   * as each date already has them is a save that changes no time (the page always sends them for a series).
   */
  const seriesEdit = (from: Job, o: { times?: { startTime: string; endTime: string }; count?: number; actor?: Actor } = {}) => (t: Tx) => {
    session.actor = o.actor ?? f.coord;
    session.tx = t;
    const d = agencyDateParts(from.startAt);
    const date = `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
    const detail = {
      vendorId: from.vendorId,
      locationId: "",
      typeId: from.typeId,
      title: from.title,
      description: "Bring a radio",
      notes: "",
      ...(o.times ?? ONTO),
      rate: "70.00",
      positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: o.count ?? 1 }],
      opsPlanRequired: false,
      contactName: "",
      contactPhone: "",
      held: false,
      flex: null,
      safetyNotes: "",
      safetyAddresses: [],
    };
    return editDetailAction({ jobId: from.id, detail, date, scope: "series", times: o.times ?? ONTO }).then((r) => {
      if (!r.ok) throw new Error(r.error);
      return r;
    });
  };

  /**
   * Runs `other` while the time edit `lock` holds its transaction open, then lets the edit commit. Returns whether
   * `other` queued behind the edit ("waited") or ran past it ("done", or its error), and how `other` ended.
   */
  async function whileEditing(lock: (t: Tx) => Promise<unknown>, other: () => Promise<unknown>) {
    let ended: unknown;
    const outcome = await outcomeWhileLocked(get().db, lock, () =>
      other().then(
        (v) => (ended = v),
        (e: unknown) => {
          ended = e;
          throw e;
        },
      ),
    );
    return { outcome, ended };
  }

  describe("a time edit and an action putting one of its holders on an overlapping detail cannot both commit", () => {
    test("a time edit and a sign-up on an overlapping detail by one of its holders cannot both commit", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const { outcome } = await whileEditing(edit(a.job.id, ontoPatch(b.job)), () => sign(p, b));
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("a sign-up holding its person while a time edit saves makes the edit wait, and the edit is refused on the conflict", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const { signupWarningVersion } = await run((t) => getSettings(t));
      const { outcome, ended } = await whileEditing(
        (t) => signUp(p, t, b.positionId, { warningVersion: signupWarningVersion, now: new Date(b.job.startAt.getTime() - 48 * HOUR) }),
        () => run(edit(a.job.id, ontoPatch(b.job))),
      );
      expect(await timesOf(a.job.id)).toEqual({ startAt: a.job.startAt, endAt: a.job.endAt });
      expect(outcome).toBe("waited");
      expect(ended).toBeInstanceOf(ScheduleConflictError);
    });

    test("against a backup claiming a spot", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      await put(await f.person(), b);
      await put(p, b, "backup");
      await get().db.update(jobPositions).set({ count: 2 }).where(eq(jobPositions.id, b.positionId));
      const { signupWarningVersion } = await run((t) => getSettings(t));
      const claim = () => run((t) => claimSpot(p, t, b.positionId, { warningVersion: signupWarningVersion, now: new Date(b.job.startAt.getTime() - 48 * HOUR) }));
      const { outcome } = await whileEditing(edit(a.job.id, ontoPatch(b.job)), claim);
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("against a coordinator assigning the holder", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const assign = () => run((t) => assignPerson(f.coord, t, b.positionId, p.userId, { notify: false, now: new Date(b.job.startAt.getTime() - 48 * HOUR) }));
      const { outcome } = await whileEditing(edit(a.job.id, ontoPatch(b.job)), assign);
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("against a no-show undo", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const noShow = await put(p, b, "no_show");
      const undo = () => run((t) => undoNoShow(f.coord, t, noShow.id, "Was there after all"));
      const { outcome } = await whileEditing(edit(a.job.id, ontoPatch(b.job)), undo);
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("against a sign-up request approval", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const { signupWarningVersion } = await run((t) => getSettings(t));
      const [request] = await get().db.insert(signupRequests).values({ jobId: b.job.id, jobPositionId: b.positionId, userId: p.userId, failedChecks: [], warningVersion: signupWarningVersion }).returning();
      const approve = () => run((t) => approveSignupRequest(f.coord, t, request.id, {}, new Date(b.job.startAt.getTime() - 48 * HOUR)));
      const { outcome } = await whileEditing(edit(a.job.id, ontoPatch(b.job)), approve);
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("against a vendor's time change a coordinator approves", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const moved = ontoPatch(b.job);
      const [change] = await get()
        .db.insert(jobChangeRequests)
        .values({ jobId: a.job.id, requestedBy: f.coord.userId, patch: { startAt: moved.startAt.toISOString(), endAt: moved.endAt.toISOString() } })
        .returning();
      const { outcome } = await whileEditing((t) => approveJobChange(f.coord, t, change.id), () => sign(p, b));
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("a bulk time edit and a sign-up by one of its holders cannot both commit", async () => {
      const { a, b } = await pair();
      const c = await f.mkJob();
      const p = await f.person();
      await put(p, a);
      await put(await f.person(), c);
      const { outcome } = await whileEditing(bulk([c.job.id, a.job.id]), () => sign(p, b));
      expect(await holding(p.userId)).toEqual([a.job.id]);
      expect(outcome).toBe("waited");
    });

    test("a series time edit and a sign-up by one of its holders cannot both commit", async () => {
      const { first, later, b } = await seriesPair();
      const p = await f.person();
      await put(p, later);
      const { outcome } = await whileEditing(seriesEdit(first.job), () => sign(p, b));
      expect(await holding(p.userId)).toEqual([later.job.id]);
      expect(outcome).toBe("waited");
    });
  });

  test("two bulk edits over overlapping details with shared holders both finish without a deadlock", async () => {
    const a = await f.mkJob();
    const b = await f.mkJob({ count: 2 });
    const c = await f.mkJob();
    const p = await f.person();
    const q = await f.person();
    await put(p, a);
    await put(p, b);
    await put(q, b);
    await put(q, c);
    const { db } = get();
    let edits: Promise<PromiseSettledResult<unknown>[]> | undefined;
    // Both edits queue behind one of the people, then run together, the second over its details in reverse.
    await db.transaction(async (gate) => {
      await lockUser(gate, p.userId);
      edits = Promise.allSettled([run(bulk([a.job.id, b.job.id], { startTime: "09:00", endTime: "11:00" })), run(bulk([c.job.id, b.job.id], { startTime: "09:30", endTime: "11:30" }))]);
      await waitForLockWaits(db, 2, 3000);
    });
    const codeOf = (e: unknown) => (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code ?? e;
    expect((await edits!).map((s) => (s.status === "fulfilled" ? "fulfilled" : codeOf(s.reason)))).toEqual(["fulfilled", "fulfilled"]);
  });

  /** The clock times every mkJob detail already has. */
  const SAME = { startTime: "17:00", endTime: "23:00" };

  test("a series save that changes no times takes no person lock", async () => {
    const { first, later } = await seriesPair();
    const p = await f.person();
    await put(p, later);
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run(seriesEdit(first.job, { times: SAME })));
    expect(outcome).toBe("done");
  });

  test("a series save that changes no times is not refused when someone signs up on a series date mid-save", async () => {
    const { db } = get();
    const { first, later } = await seriesPair();
    await db.update(jobPositions).set({ count: 2 }).where(inArray(jobPositions.jobId, [first.job.id, later.job.id]));
    const p = await f.person();
    const q = await f.person();
    await put(p, later);
    const { signupWarningVersion } = await run((t) => getSettings(t));
    let saving: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      // The later date is held (another save), so the series save waits for it after reading the dates.
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, later.job.id)).for("update");
      saving = run(seriesEdit(first.job, { times: SAME, count: 2 })).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await signUp(q, holder, later.positionId, { warningVersion: signupWarningVersion, now: new Date(later.job.startAt.getTime() - 48 * HOUR) });
    });
    expect(await saving).toBe("saved");
  });

  test("a series save is refused when a date of the series reopens while it waits for a holder", async () => {
    const { db } = get();
    const { first, later } = await seriesPair();
    // A canceled third date, the day after the later one.
    const third = await f.mkJob();
    const DAY = 24 * HOUR;
    const [{ seriesId }] = await db.select({ seriesId: jobs.seriesId }).from(jobs).where(eq(jobs.id, later.job.id));
    await db
      .update(jobs)
      .set({ seriesId, startAt: new Date(later.job.startAt.getTime() + DAY), endAt: new Date(later.job.endAt.getTime() + DAY), state: "canceled" })
      .where(eq(jobs.id, third.job.id));
    const p = await f.person();
    await put(p, later);
    let saving: Promise<unknown> | undefined;
    await db.transaction(async (gate) => {
      await lockUser(gate, p.userId);
      saving = run(seriesEdit(first.job)).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      // Another coordinator reactivates the third date: the save read its dates before this.
      await gate.update(jobs).set({ state: "scheduled" }).where(eq(jobs.id, third.job.id));
    });
    // Saving would give the third date the new description but not the new times.
    expect(await saving).toEqual(new ValidationError("This detail's date changed. Reload the page and try again."));
    const [after] = await db.select({ startAt: jobs.startAt, description: jobs.description }).from(jobs).where(eq(jobs.id, third.job.id));
    expect(after.startAt).toEqual(new Date(later.job.startAt.getTime() + DAY));
    expect(after.description).not.toBe("Bring a radio");
  });

  test("a bulk time edit by someone who may not edit the detail is refused before it locks the people on it", async () => {
    const { a } = await pair();
    const p = await f.person();
    await put(p, a);
    const outsider = await f.person();
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run((t) => applyEdit(outsider, t, [a.job.id], ONTO)));
    expect(outcome).toBeInstanceOf(ForbiddenError);
  });

  test("a series time save by someone who may not edit the detail is refused before it locks the people on it", async () => {
    const { first, later } = await seriesPair();
    const p = await f.person();
    await put(p, later);
    const outsider = await f.person();
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run(seriesEdit(first.job, { actor: outsider })));
    expect(outcome).toBeInstanceOf(ForbiddenError);
  });

  test("a bulk edit that changes only the rate takes no person lock", async () => {
    const { first, later } = await seriesPair();
    const p = await f.person();
    await put(p, later);
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run(bulk([first.job.id, later.job.id], { rateCents: first.job.rateCents + 100 })));
    expect(outcome).toBe("done");
  });

  test("a bulk edit whose clock times equal the current ones takes no person lock", async () => {
    const { first, later } = await seriesPair();
    const p = await f.person();
    await put(p, later);
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run(bulk([first.job.id, later.job.id], SAME)));
    expect(outcome).toBe("done");
  });

  test("a bulk edit with no time change is not refused when someone signs up on one of its details mid-save", async () => {
    const { db } = get();
    const { first, later } = await seriesPair();
    await db.update(jobPositions).set({ count: 2 }).where(inArray(jobPositions.jobId, [first.job.id, later.job.id]));
    const p = await f.person();
    const q = await f.person();
    await put(p, later);
    const { signupWarningVersion } = await run((t) => getSettings(t));
    let saving: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, later.job.id)).for("update");
      saving = run(bulk([first.job.id, later.job.id], { ...SAME, rateCents: first.job.rateCents + 100 })).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await signUp(q, holder, later.positionId, { warningVersion: signupWarningVersion, now: new Date(later.job.startAt.getTime() - 48 * HOUR) });
    });
    expect(await saving).toBe("saved");
  });

  test("a bulk edit whose detail another edit moves before it holds the detail is refused as the date changed", async () => {
    const { db } = get();
    const { a, b } = await pair();
    await put(await f.person(), a);
    let editing: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, a.job.id)).for("update");
      // Read before the move: the times it sends are the detail's own, so no one is locked.
      editing = run(bulk([a.job.id], SAME)).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await holder.update(jobs).set(ontoPatch(b.job)).where(eq(jobs.id, a.job.id));
    });
    // Saving now would move the people back without their locks.
    expect(await editing).toEqual(new ValidationError("This detail's date changed. Reload the page and try again."));
    expect(await timesOf(a.job.id)).toEqual(ontoPatch(b.job));
  });

  test("a bulk edit preview takes no person lock", async () => {
    const { a } = await pair();
    const p = await f.person();
    await put(p, a);
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run((t) => previewEdit(f.coord, t, [a.job.id], ONTO)));
    expect(outcome).toBe("done");
  });

  test("a sign-up landing between the read and the job locks refuses a bulk edit with the retry message", async () => {
    const { db } = get();
    const { a } = await pair({ count: 2 });
    const p = await f.person();
    const q = await f.person();
    await put(p, a);
    const { signupWarningVersion } = await run((t) => getSettings(t));
    let editing: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, a.job.id)).for("update");
      editing = run(bulk([a.job.id])).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await signUp(q, holder, a.positionId, { warningVersion: signupWarningVersion, now: new Date(a.job.startAt.getTime() - 48 * HOUR) });
    });
    expect(await editing).toEqual(new ValidationError(RETRY));
    expect(await timesOf(a.job.id)).toEqual({ startAt: a.job.startAt, endAt: a.job.endAt });
  });

  test("two time edits of different details that share a holder run one after the other", async () => {
    const p = await f.person();
    const a = await f.mkJob({ hours: [8, 10] });
    const c = await f.mkJob();
    // The same day as `a`, 18:00-20:00.
    const [cJob] = await get()
      .db.update(jobs)
      .set({ startAt: new Date(a.job.startAt.getTime() + 10 * HOUR), endAt: new Date(a.job.startAt.getTime() + 12 * HOUR) })
      .where(eq(jobs.id, c.job.id))
      .returning();
    await put(p, a);
    await put(p, { job: cJob, positionId: c.positionId });
    // Each alone is fine (12:00-16:00 against 18:00-20:00, 14:00-18:00 against 08:00-10:00); together they overlap.
    const aTo = { startAt: new Date(a.job.startAt.getTime() + 4 * HOUR), endAt: new Date(a.job.startAt.getTime() + 8 * HOUR) };
    const cTo = { startAt: new Date(a.job.startAt.getTime() + 6 * HOUR), endAt: new Date(a.job.startAt.getTime() + 10 * HOUR) };
    const { outcome, ended } = await whileEditing(edit(a.job.id, aTo), () => run(edit(c.job.id, cTo)));
    expect(await timesOf(c.job.id)).toEqual({ startAt: cJob.startAt, endAt: cJob.endAt });
    expect(await timesOf(a.job.id)).toEqual(aTo);
    expect(outcome).toBe("waited");
    expect(ended).toBeInstanceOf(ScheduleConflictError);
  });

  test("an edit that changes no time takes no person lock", async () => {
    const { a } = await pair();
    const p = await f.person();
    await put(p, a);
    // The editor sends the times it shows even when they did not change.
    const sameTimes = { startAt: a.job.startAt, endAt: a.job.endAt, description: "Bring a radio" };
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, p.userId), () => run(edit(a.job.id, sameTimes)));
    expect(outcome).toBe("done");
  });

  test("a time edit of a detail with no holders is not refused", async () => {
    const { a, b } = await pair();
    const outcome = await outcomeWhileLocked(get().db, (t) => lockUser(t, f.coord.userId), () => run(edit(a.job.id, ontoPatch(b.job))));
    expect(outcome).toBe("done");
    expect(await timesOf(a.job.id)).toEqual(ontoPatch(b.job));
  });

  test("a sign-up landing between the read and the job lock refuses the edit with the retry message", async () => {
    const { db } = get();
    const { a, b } = await pair({ count: 2 });
    const p = await f.person();
    const q = await f.person();
    await put(p, a);
    const { signupWarningVersion } = await run((t) => getSettings(t));
    let editing: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      // The detail is held (another save), so the edit has read and locked its holders and waits for the detail.
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, a.job.id)).for("update");
      editing = run(edit(a.job.id, ontoPatch(b.job))).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await signUp(q, holder, a.positionId, { warningVersion: signupWarningVersion, now: new Date(a.job.startAt.getTime() - 48 * HOUR) });
    });
    expect(await editing).toEqual(new ValidationError(RETRY));
    expect(await timesOf(a.job.id)).toEqual({ startAt: a.job.startAt, endAt: a.job.endAt });
  });

  test("an edit that sent the times it read is refused when a time edit lands before it holds the detail", async () => {
    const { db } = get();
    const { a, b } = await pair();
    await put(await f.person(), a);
    let editing: Promise<unknown> | undefined;
    await db.transaction(async (holder) => {
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, a.job.id)).for("update");
      // Read before the move: no time changes, so no one is locked.
      editing = run(edit(a.job.id, { startAt: a.job.startAt, endAt: a.job.endAt, description: "Bring a radio" })).then(
        () => "saved",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await holder.update(jobs).set(ontoPatch(b.job)).where(eq(jobs.id, a.job.id));
    });
    // Saving now would move the people back without their locks.
    expect(await editing).toEqual(new ValidationError("This detail's date changed. Reload the page and try again."));
    expect(await timesOf(a.job.id)).toEqual(ontoPatch(b.job));
  });

  /** Lock order: while it waits for a person, the save holds no detail. */
  describe("a save that moves times waits for the people before it holds the detail", () => {
    async function detailFreeWhileWaiting(p: Actor, jobId: string, save: (t: Tx) => Promise<unknown>) {
      const { db } = get();
      let saving: Promise<unknown> | undefined;
      let free: unknown;
      await db.transaction(async (holder) => {
        await lockUser(holder, p.userId);
        saving = run(save).then(
          () => "saved",
          (e: unknown) => e,
        );
        await waitForLockWaits(db, 1, 3000);
        free = await db
          .transaction((t) => t.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).for("update", { noWait: true }))
          .then(
            () => true,
            (e: unknown) => e,
          );
      });
      return { free, saved: await saving };
    }

    test("a coordinator's time edit", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      expect(await detailFreeWhileWaiting(p, a.job.id, edit(a.job.id, ontoPatch(b.job)))).toEqual({ free: true, saved: "saved" });
    });

    test("approving a vendor's time change", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      const moved = ontoPatch(b.job);
      const [change] = await get()
        .db.insert(jobChangeRequests)
        .values({ jobId: a.job.id, requestedBy: f.coord.userId, patch: { startAt: moved.startAt.toISOString(), endAt: moved.endAt.toISOString() } })
        .returning();
      expect(await detailFreeWhileWaiting(p, a.job.id, (t) => approveJobChange(f.coord, t, change.id))).toEqual({ free: true, saved: "saved" });
    });

    test("approving a vendor request with new times", async () => {
      const { a, b } = await pair();
      const p = await f.person();
      await put(p, a);
      await get().db.update(jobs).set({ state: "requested" }).where(eq(jobs.id, a.job.id));
      expect(await detailFreeWhileWaiting(p, a.job.id, (t) => approveRequest(f.coord, t, a.job.id, ontoPatch(b.job)))).toEqual({ free: true, saved: "saved" });
    });

    test("a bulk time edit", async () => {
      const { a } = await pair();
      const p = await f.person();
      await put(p, a);
      expect(await detailFreeWhileWaiting(p, a.job.id, bulk([a.job.id]))).toEqual({ free: true, saved: "saved" });
    });

    test("a series time edit from the detail page", async () => {
      const { first, later } = await seriesPair();
      const p = await f.person();
      await put(p, later);
      // The first date has no one on it: the save must not hold it either while it waits for the later date's person.
      expect(await detailFreeWhileWaiting(p, first.job.id, seriesEdit(first.job))).toEqual({ free: true, saved: "saved" });
    });
  });
});
