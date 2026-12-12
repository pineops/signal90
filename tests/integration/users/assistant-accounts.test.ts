import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "./helpers";
import { accessReviewItems, qualifications, ranks, shiftTeams, shiftTimes, users } from "@/db/schema";
import { ForbiddenError } from "@/domain/errors";
import { seed } from "@/db/seed";
import type { Db, Tx } from "@/db/client";
import type { Actor, Role } from "@/domain/actor";
import { flagOverview, flagRecord, userRecord } from "@/domain/admin/views";
import { createInvite } from "@/domain/auth/invites";
import { coordinatorTodo } from "@/domain/coordinator/views";
import { decideQualificationRequest, grantQualification, requestQualification, revokeQualification } from "@/domain/jobs/qualifications";
import { updateSettings } from "@/domain/settings/settings";
import { agencyDayKey } from "@/domain/time/agency-time";
import { changeThroughReview, startAccessReview } from "@/domain/users/access-review";
import { runBulk } from "@/domain/users/bulk";
import { setHireDate } from "@/domain/users/hire-date";
import { agencyAddressTargets, sendStaffPasswordReset, setAllToAgencyAddress, signOutEverywhere, updateMailingAddressFor } from "@/domain/users/staff-access";
import { liftSuspension, suspendUser } from "@/domain/users/suspension";
import { createUser, deactivateUser, departureChecklist, reactivateUser, updateUser } from "@/domain/users/users";
import { setManagedVendors } from "@/domain/vendors/managers";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const ACCOUNTS = "Assistant coordinators can change only deputy and assistant coordinator accounts.";
const ROLES = "Only coordinators and admins give or change roles.";
const OWN_ROW = "You cannot change your own rank, flags or shift.";

/** Owner decisions: assistant coordinators manage deputy and assistant coordinator accounts; roles stay with coordinators and admins. */
describe("what an assistant coordinator may do to accounts", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let asst: Actor;
  let other: Actor;
  let coord: Actor;
  let admin: Actor;
  let deputyRank = "";
  let sergeant = "";
  let flagId = "";
  let seq = 0;

  const run = <T,>(fn: Parameters<Db["transaction"]>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) => get().db.transaction(fn);
  const runTx = run;
  const today = () => agencyDayKey(new Date());
  const input = (o: { role: Role }) => ({ email: `asst-new${seq++}@example.test`, name: "New Person", phone: null, role: o.role, rankId: null, badgeNumber: null });
  /** A new account of `role`, named so the bulk lists (in name order) come back in a known order. */
  const person = async (role: Role, name: string) => (await makeUser(get().db, role, `${name}${seq++}@example.test`, { name, rankId: deputyRank })).actor;
  const roleOf = async (id: string) => (await get().db.select({ role: users.role }).from(users).where(eq(users.id, id)))[0].role;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    await seed(db);
    const rankRows = await db.select().from(ranks);
    deputyRank = rankRows.find((r) => r.name === "Deputy Sheriff")!.id;
    sergeant = rankRows.find((r) => r.name === "CSO")!.id;
    [{ id: flagId }] = await db.insert(qualifications).values({ name: "Assistant test flag" }).returning();
    asst = await person("assistant_coordinator", "Zed Assistant");
    other = await person("assistant_coordinator", "Other Assistant");
    coord = await person("coordinator", "Bea Coordinator");
    admin = await person("admin", "Cy Admin");
  });

  test("invites a deputy and is refused any other role", async () => {
    await expect(run((tx) => createUser(asst, tx, input({ role: "personnel" })))).resolves.toBeDefined();
    for (const role of ["assistant_coordinator", "coordinator", "admin"] as const) await expect(run((tx) => createUser(asst, tx, input({ role })))).rejects.toThrow(ROLES);
  });

  test("invites a deputy without a shift: setting one is refused, and the coordinator sets it", async () => {
    const { db } = get();
    const [team] = await db.insert(shiftTeams).values({ name: "Assistant Alpha", cycle: "1100", anchorDate: "2027-01-01" }).returning();
    const [time] = await db.insert(shiftTimes).values({ label: "Assistant 6 AM to 6 PM", startTime: "06:00", endTime: "18:00" }).returning();
    await expect(run((tx) => createUser(asst, tx, { ...input({ role: "personnel" }), shiftTeamId: team.id, shiftTimeId: time.id }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run((tx) => createUser(coord, tx, { ...input({ role: "personnel" }), shiftTeamId: team.id, shiftTimeId: time.id }))).resolves.toMatchObject({ shiftTeamId: team.id });
  });

  test("edits, suspends, resets and deactivates a deputy and another assistant", async () => {
    for (const role of ["personnel", "assistant_coordinator"] as const) {
      const target = await person(role, "Target");
      await expect(run((tx) => updateUser(asst, tx, target.userId, { name: "Renamed", phone: null, badgeNumber: "9" }))).resolves.toMatchObject({ name: "Renamed" });
      await expect(run((tx) => updateMailingAddressFor(asst, tx, target.userId, "12 Elm St, Springfield, IL 62701"))).resolves.toBeUndefined();
      await expect(run((tx) => createInvite(asst, tx, target.userId))).resolves.toBeUndefined();
      await expect(run((tx) => sendStaffPasswordReset(asst, tx, target.userId))).resolves.toBeUndefined();
      await expect(run((tx) => signOutEverywhere(asst, tx, target.userId))).resolves.toBe(0);
      await expect(run((tx) => suspendUser(asst, tx, target.userId, { reason: "Pending review", until: null, removeFutureAssignments: false }))).resolves.toMatchObject({ suspensionReason: "Pending review" });
      await expect(run((tx) => liftSuspension(asst, tx, target.userId))).resolves.toMatchObject({ suspensionReason: null });
      await expect(run((tx) => departureChecklist(asst, tx, target.userId, today()))).resolves.toBeDefined();
      await expect(run((tx) => deactivateUser(asst, tx, target.userId, { reason: "Left", lastDay: today() }))).resolves.toMatchObject({ user: { active: false } });
      await expect(run((tx) => reactivateUser(asst, tx, target.userId, "Came back"))).resolves.toMatchObject({ active: true });
    }
  });

  test("cannot touch a coordinator or admin account", async () => {
    for (const target of [coord, admin]) {
      const id = target.userId;
      await expect(run((tx) => updateUser(asst, tx, id, { name: "Renamed" }))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => updateMailingAddressFor(asst, tx, id, "12 Elm St, Springfield, IL 62701"))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => suspendUser(asst, tx, id, { reason: "x", until: null, removeFutureAssignments: false }))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => liftSuspension(asst, tx, id))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => sendStaffPasswordReset(asst, tx, id))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => signOutEverywhere(asst, tx, id))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => createInvite(asst, tx, id))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => departureChecklist(asst, tx, id, today()))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => deactivateUser(asst, tx, id, { reason: "x", lastDay: today() }))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => reactivateUser(asst, tx, id, "x"))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => grantQualification(asst, tx, id, flagId))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => setHireDate(asst, tx, id, "2010-01-01"))).rejects.toThrow(ACCOUNTS);
      await expect(run((tx) => setManagedVendors(asst, tx, id, []))).rejects.toThrow(ACCOUNTS);
    }
  });

  test("a sign-out everywhere racing a promotion to coordinator waits for it and is refused", async () => {
    const { db } = get();
    const target = await person("personnel", "Promoted");
    let signOut: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await updateUser(coord, tx, target.userId, { role: "coordinator" });
      // The sign-out starts while the promotion is not yet committed, then waits on the person's row until it is.
      signOut = run((t2) => signOutEverywhere(asst, t2, target.userId)).then((n) => n, (e: unknown) => e);
      await Promise.race([signOut, waitForLockWaits(db)]);
    });
    expect(await signOut).toMatchObject({ message: ACCOUNTS });
  });

  test("the account pages and flag lists show coordinator and admin accounts read-only to them", async () => {
    expect((await run((tx) => userRecord(asst, tx, coord.userId))).canChange).toBe(false);
    expect((await run((tx) => userRecord(asst, tx, admin.userId))).canChange).toBe(false);
    expect((await run((tx) => userRecord(asst, tx, other.userId))).canChange).toBe(true);
    const flag = await run((tx) => requestQualification(coord, tx, flagId));
    expect((await run((tx) => flagOverview(asst, tx))).requests.find((r) => r.id === flag.id)?.canDecide).toBe(false);
    expect((await run((tx) => flagOverview(admin, tx))).requests.find((r) => r.id === flag.id)?.canDecide).toBe(true);
    expect((await run((tx) => coordinatorTodo(asst, tx))).flagRequests.find((r) => r.id === flag.id)?.canDecide).toBe(false);
    expect((await run((tx) => coordinatorTodo(admin, tx))).flagRequests.find((r) => r.id === flag.id)?.canDecide).toBe(true);
    await expect(run((tx) => decideQualificationRequest(asst, tx, flag.id, { approve: false, reason: "No" }))).rejects.toThrow(ACCOUNTS);
    const candidates = (await run((tx) => flagRecord(asst, tx, flagId))).candidates.map((c) => c.id);
    expect(candidates).toContain(other.userId);
    expect(candidates).not.toContain(coord.userId);
    expect(candidates).not.toContain(admin.userId);
  });

  test("changes the rank of a deputy and of another assistant, never their own", async () => {
    const deputy = await person("personnel", "Ranked");
    await expect(run((tx) => updateUser(asst, tx, deputy.userId, { rankId: sergeant }))).resolves.toMatchObject({ rankId: sergeant });
    await expect(run((tx) => updateUser(asst, tx, other.userId, { rankId: sergeant }))).resolves.toMatchObject({ rankId: sergeant });
    await expect(run((tx) => updateUser(asst, tx, asst.userId, { rankId: sergeant }))).rejects.toThrow("You cannot change your own rank.");
    // Saving their own account with the rank as it is still works.
    await expect(run((tx) => updateUser(asst, tx, asst.userId, { name: "Zed Assistant", rankId: deputyRank, role: "assistant_coordinator" }))).resolves.toMatchObject({ rankId: deputyRank });
  });

  test("cannot give or remove their own special flags", async () => {
    const MSG = "You cannot give or remove your own special flags.";
    await expect(run((tx) => grantQualification(asst, tx, asst.userId, flagId))).rejects.toThrow(MSG);
    await run((tx) => grantQualification(other, tx, asst.userId, flagId));
    await expect(run((tx) => revokeQualification(asst, tx, asst.userId, flagId))).rejects.toThrow(MSG);
  });

  test("a change racing a coordinator's promotion of the same deputy to coordinator is refused, not applied to a coordinator", async () => {
    const { db } = get();
    const changes: Record<string, (tx: Tx, id: string) => Promise<unknown>> = {
      update: (tx, id) => updateUser(asst, tx, id, { name: "Renamed In Race" }),
      suspend: (tx, id) => suspendUser(asst, tx, id, { reason: "Race", until: null, removeFutureAssignments: false }),
      deactivate: (tx, id) => deactivateUser(asst, tx, id, { reason: "Race", lastDay: today() }),
    };
    for (const [name, change] of Object.entries(changes)) {
      const deputy = await person("personnel", "Race Deputy");
      let promoted!: () => void;
      const reached = new Promise<void>((resolve) => (promoted = resolve));
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const promotion = db.transaction(async (tx) => {
        await updateUser(coord, tx, deputy.userId, { role: "coordinator" });
        promoted();
        await gate;
      });
      await reached;
      const attempt = db.transaction((tx) => change(tx, deputy.userId)).then(
        () => "applied",
        (e: unknown) => (e instanceof Error ? e.message : e),
      );
      try {
        await waitForLockWaits(db);
      } finally {
        release();
        await Promise.allSettled([promotion, attempt]);
      }
      expect(await attempt, name).toBe(ACCOUNTS);
      const [row] = await db.select().from(users).where(eq(users.id, deputy.userId));
      expect(row, name).toMatchObject({ role: "coordinator", active: true, suspensionReason: null, name: "Race Deputy" });
    }
  });

  test("cannot deactivate themselves", async () => {
    await expect(run((tx) => deactivateUser(asst, tx, asst.userId, { reason: "x", lastDay: today() }))).rejects.toThrow("You cannot deactivate your own account.");
  });

  test("cannot give, change or remove anyone's role, and saving an account with its role unchanged works", async () => {
    const deputy = await person("personnel", "Promoted");
    await expect(run((tx) => updateUser(asst, tx, deputy.userId, { role: "assistant_coordinator" }))).rejects.toThrow(ROLES);
    await expect(run((tx) => updateUser(asst, tx, other.userId, { role: "personnel" }))).rejects.toThrow(ROLES);
    await expect(run((tx) => updateUser(asst, tx, asst.userId, { role: "personnel" }))).rejects.toThrow(ROLES);
    await expect(run((tx) => updateUser(asst, tx, deputy.userId, { name: "Promoted", role: "personnel" }))).resolves.toMatchObject({ role: "personnel" });
    expect(await roleOf(deputy.userId)).toBe("personnel");
    expect(await roleOf(other.userId)).toBe("assistant_coordinator");
  });

  test("a coordinator gives and removes the role", async () => {
    const deputy = await person("personnel", "Raised");
    await expect(run((tx) => updateUser(coord, tx, deputy.userId, { role: "assistant_coordinator" }))).resolves.toMatchObject({ role: "assistant_coordinator" });
    await expect(run((tx) => updateUser(coord, tx, deputy.userId, { role: "personnel" }))).resolves.toMatchObject({ role: "personnel" });
    await expect(run((tx) => createUser(coord, tx, input({ role: "assistant_coordinator" })))).resolves.toMatchObject({ role: "assistant_coordinator" });
    await expect(run((tx) => createUser(coord, tx, input({ role: "admin" })))).rejects.toThrow("Only admins can manage admin accounts.");
  });

  // Review Focus 5
  test("a bulk password reset over a mixed selection skips coordinator, admin and their own role change", async () => {
    const deputy = await person("personnel", "Ada Deputy");
    const r = await runBulk(asst, runTx, [deputy.userId, coord.userId, admin.userId], { kind: "password_reset" });
    expect(r.changed.map((p) => p.id)).toEqual([deputy.userId]);
    expect(r.skipped.map((p) => p.reason)).toEqual([ACCOUNTS, ACCOUNTS]);
  });

  // Review Focus 5
  test("a bulk rank change over a deputy, a coordinator, an admin and themselves changes the deputy only and aborts nothing", async () => {
    const deputy = await person("personnel", "Ada Ranked");
    const r = await runBulk(asst, runTx, [deputy.userId, coord.userId, admin.userId, asst.userId], { kind: "rank", rankId: sergeant, reason: "Promotion list" });
    expect(r.changed.map((p) => p.id)).toEqual([deputy.userId]);
    expect(r.skipped.map((p) => [p.id, p.reason])).toEqual([
      [coord.userId, ACCOUNTS],
      [admin.userId, ACCOUNTS],
      [asst.userId, OWN_ROW],
    ]);
    expect((await get().db.select({ rankId: users.rankId }).from(users).where(eq(users.id, asst.userId)))[0].rankId).toBe(deputyRank);
  });

  test("a bulk flag change by an assistant skips their own row", async () => {
    const deputy = await person("personnel", "Ada Flagged");
    // Their own row holds the flag already (given here, so the test stands alone): skipped as their own before that is checked.
    const [{ id: held }] = await get().db.insert(qualifications).values({ name: "Assistant bulk test flag" }).returning();
    await run((tx) => grantQualification(other, tx, asst.userId, held));
    const r = await runBulk(asst, runTx, [deputy.userId, asst.userId], { kind: "flag_add", qualificationId: held });
    expect(r.changed.map((p) => p.id)).toEqual([deputy.userId]);
    expect(r.skipped.map((p) => p.reason)).toEqual([OWN_ROW]);
  });

  test("a bulk role change by an assistant skips everyone", async () => {
    const deputy = await person("personnel", "Ada Role");
    const r = await runBulk(asst, runTx, [deputy.userId, other.userId, coord.userId], { kind: "role", role: "assistant_coordinator", reason: "Office help" });
    expect(r.changed).toEqual([]);
    expect(r.skipped.map((p) => [p.id, p.reason])).toEqual([
      [deputy.userId, ROLES],
      [coord.userId, ACCOUNTS],
      [other.userId, ROLES],
    ]);
    expect(await roleOf(deputy.userId)).toBe("personnel");
  });

  test("a change through the access review cannot reach a coordinator or change a role", async () => {
    const { db } = get();
    const deputy = await person("personnel", "Reviewed");
    const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
    const items = new Map((await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id))).map((i) => [i.userId, i.id]));
    await expect(run((tx) => changeThroughReview(asst, tx, items.get(coord.userId)!, { rankId: sergeant, reason: "x" }))).rejects.toThrow("Coordinators and admins only.");
    await expect(run((tx) => changeThroughReview(asst, tx, items.get(deputy.userId)!, { role: "coordinator", reason: "x" }))).rejects.toThrow("Coordinators and admins only.");
    expect(await roleOf(deputy.userId)).toBe("personnel");
    expect((await db.select({ rankId: users.rankId }).from(users).where(eq(users.id, coord.userId)))[0].rankId).toBe(deputyRank);
  });
});

// Each test counts accounts, so each has a database of its own and the order they run in does not matter.
describe("the agency address set by an assistant", () => {
  describe("the accounts it covers", () => {
    const get = useTestDb();

    test("covers deputies and assistants only", async () => {
      const { db } = get();
      const admin = (await makeUser(db, "admin", "aac-admin@example.test")).actor;
      const asst = (await makeUser(db, "assistant_coordinator", "aac-asst@example.test")).actor;
      await makeUser(db, "personnel", "aac-dep@example.test");
      await makeUser(db, "coordinator", "aac-coord@example.test");
      await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "1 Agency Way\nPine Harbor, FL 32401" } }));
      const p = await db.transaction((tx) => agencyAddressTargets(asst, tx));
      expect(p.roles).toEqual({ personnel: 1, assistant_coordinator: 1, coordinator: 0, admin: 0 });
      expect(p.toChange).toBe(2);
      const forAdmin = await db.transaction((tx) => agencyAddressTargets(admin, tx));
      expect(forAdmin.roles).toEqual({ personnel: 1, assistant_coordinator: 1, coordinator: 1, admin: 1 });
    });
  });

  describe("their own account", () => {
    const get = useTestDb();

    test("leaves out their own account while staff address self-edit is off, in the preview and the apply", async () => {
      const { db } = get();
      const admin = (await makeUser(db, "admin", "aac2-admin@example.test")).actor;
      const asst = (await makeUser(db, "assistant_coordinator", "aac2-asst@example.test")).actor;
      const other = (await makeUser(db, "assistant_coordinator", "aac2-other@example.test")).actor;
      await db.update(users).set({ mailingAddress: "5 Own St, Springfield, IL 62701" }).where(eq(users.id, asst.userId));
      await db.transaction((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: false, agency: { address: "2 Agency Way\nPine Harbor, FL 32401" } }));
      try {
        const p = await db.transaction((tx) => agencyAddressTargets(asst, tx));
        const forAdmin = await db.transaction((tx) => agencyAddressTargets(admin, tx));
        expect(forAdmin.roles.assistant_coordinator - p.roles.assistant_coordinator).toBe(1);
        await db.transaction((tx) => setAllToAgencyAddress(asst, tx, p));
        const address = async (id: string) => (await db.select({ a: users.mailingAddress }).from(users).where(eq(users.id, id)))[0].a;
        expect(await address(asst.userId)).toBe("5 Own St, Springfield, IL 62701");
        expect(await address(other.userId)).toBe("2 Agency Way\nPine Harbor, FL 32401");
      } finally {
        await db.transaction((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: true }));
      }
    });
  });
});
