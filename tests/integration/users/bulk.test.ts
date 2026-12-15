import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { auditLog, invites, qualifications, ranks, sessions, shiftTeams, shiftTimes, userQualifications, users, verifications, w9RequestPeople, w9Requests, w9s } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { userDirectory } from "@/domain/admin/views";
import { signUp } from "@/domain/assignments/signup";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { planBulk, runBulk, type BulkUserAction } from "@/domain/users/bulk";
import { RESET_LIMIT_MESSAGE, sendStaffPasswordReset, signOutEverywhere, updateMailingAddressFor } from "@/domain/users/staff-access";
import { getSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { createInvite } from "@/domain/auth/invites";
import { RESET_REQUEST_LIMIT } from "@/domain/auth/sign-in-policy";

describe("Users list statuses, bulk changes and staff account actions", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let admin: Actor;
  let coordinator: Actor;
  let personnel: Actor;
  let vendor: Actor;
  let motors: string;
  let k9: string;
  let sergeant: string;
  let deputyRank: string;
  const people: string[] = [];

  const runTx = <T,>(fn: Parameters<ReturnType<typeof get>["db"]["transaction"]>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) => get().db.transaction(fn);
  const run = (actor: Actor, ids: string[], action: BulkUserAction) => runBulk(actor, runTx, ids, action);

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(mail);
    await seed(db);
    admin = (await makeUser(db, "admin", "boss@example.test")).actor;
    coordinator = (await makeUser(db, "coordinator", "coord@example.test")).actor;
    personnel = (await makeUser(db, "personnel", "dep@example.test")).actor;
    vendor = (await makeUser(db, "vendor", "vend@example.test")).actor;
    const flagRows = await db.select().from(qualifications);
    motors = flagRows.find((q) => q.name === "Motors")!.id;
    k9 = flagRows.find((q) => q.name === "K9")!.id;
    const rankRows = await db.select().from(ranks);
    sergeant = rankRows.find((r) => r.name === "CSO")!.id;
    deputyRank = rankRows.find((r) => r.name === "Deputy Sheriff")!.id;
    for (let i = 0; i < 5; i++) people.push((await makeUser(db, "personnel", `p${i}@example.test`, { rankId: deputyRank, mailingAddress: "12 Gulf Ave, Bayside, FL 32400" })).row.id);
  });

  test("each status is computed: address, W-9 and sign-in", async () => {
    const { db } = get();
    const noAddress = (await makeUser(db, "personnel", "noaddr@example.test", {}, { w9: false })).row.id;
    const partial = (await makeUser(db, "personnel", "partial@example.test", { mailingAddress: "12 Gulf Ave", lockedAt: new Date() })).row.id;
    const signed = (await makeUser(db, "personnel", "signed@example.test", { mailingAddress: "PO Box 9, Pine Harbor, FL 32401", lastSignInAt: new Date() })).row.id;
    const asked = (await makeUser(db, "personnel", "asked@example.test")).row.id;
    const [request] = await db.insert(w9Requests).values({ requestedBy: admin.userId, requestedAt: new Date(Date.now() + 1000), audience: { kind: "everyone" }, audienceLabel: "Everyone", dueOn: "2099-01-01" }).returning();
    await db.insert(w9RequestPeople).values({ requestId: request.id, userId: asked });
    const [pastRequest] = await db.insert(w9Requests).values({ requestedBy: admin.userId, requestedAt: new Date(Date.now() + 1000), audience: { kind: "everyone" }, audienceLabel: "Everyone", dueOn: "2020-01-01" }).returning();
    await db.insert(w9RequestPeople).values({ requestId: pastRequest.id, userId: signed });

    const list = await db.transaction((tx) => userDirectory(coordinator, tx));
    const row = (id: string) => list.find((u) => u.id === id)!;
    expect(row(noAddress)).toMatchObject({ address: "missing", w9: "missing", signIn: "invited" });
    expect(row(partial)).toMatchObject({ address: "incomplete", w9: "current", signIn: "locked" });
    expect(row(signed)).toMatchObject({ address: "on_file", w9: "expired", signIn: "active" });
    // A request due far ahead does not make it Expiring yet.
    expect(row(asked).w9).toBe("current");
    await db.update(w9Requests).set({ dueOn: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) }).where(eq(w9Requests.id, request.id));
    expect((await db.transaction((tx) => userDirectory(coordinator, tx))).find((u) => u.id === asked)!.w9).toBe("expiring");
    await db.insert(w9s).values({ userId: noAddress, fileId: (await db.select().from(w9s).limit(1))[0].fileId, status: "pending", current: false });
    expect((await db.transaction((tx) => userDirectory(coordinator, tx))).find((u) => u.id === noAddress)!.w9).toBe("pending");
    // An accepted invite counts as signed in.
    await db.transaction((tx) => createInvite(admin, tx, noAddress));
    await db.update(invites).set({ usedAt: new Date() }).where(eq(invites.userId, noAddress));
    expect((await db.transaction((tx) => userDirectory(coordinator, tx))).find((u) => u.id === noAddress)!.signIn).toBe("active");
    expect(row(people[0]).flags).toEqual([]);
  });

  test("bulk add a flag: applied once per person, skipped for those who have it, each audited under one bulk id", async () => {
    const { db } = get();
    await db.insert(userQualifications).values({ userId: people[0], qualificationId: motors, grantedBy: admin.userId });
    const plan = await db.transaction((tx) => planBulk(coordinator, tx, people, { kind: "flag_add", qualificationId: motors }));
    expect(plan.summary).toBe("Add Motors");
    expect(plan.apply).toHaveLength(4);
    expect(plan.skip).toEqual([expect.objectContaining({ id: people[0], reason: "Already has Motors." })]);
    const result = await run(coordinator, people, { kind: "flag_add", qualificationId: motors });
    expect(new Set(result.changed.map((p) => p.id))).toEqual(new Set(people.slice(1)));
    expect(result.skipped.map((p) => p.id)).toEqual([people[0]]);
    const entries = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.qualification_grant"), inArray(auditLog.entityId, people.slice(1))));
    expect(entries).toHaveLength(4);
    for (const e of entries) expect((e.after as { bulkId: string }).bulkId).toBe(result.bulkId);
    const list = await db.transaction((tx) => userDirectory(coordinator, tx));
    for (const id of people) expect(list.find((u) => u.id === id)!.flags.map((f) => f.name)).toEqual(["Motors"]);
  });

  test("bulk remove a flag skips people without it", async () => {
    const { db } = get();
    await db.insert(userQualifications).values({ userId: people[1], qualificationId: k9, grantedBy: admin.userId });
    const result = await run(coordinator, people.slice(0, 3), { kind: "flag_remove", qualificationId: k9 });
    expect(result.changed.map((p) => p.id)).toEqual([people[1]]);
    expect(result.skipped.map((p) => p.reason)).toEqual(["Does not have K9.", "Does not have K9."]);
  });

  test("bulk rank change needs a reason, records it with before and after, and skips people already at that rank", async () => {
    const { db } = get();
    await expect(run(coordinator, people, { kind: "rank", rankId: sergeant, reason: " " })).rejects.toBeInstanceOf(ValidationError);
    await db.update(users).set({ rankId: sergeant }).where(eq(users.id, people[4]));
    const result = await run(coordinator, people, { kind: "rank", rankId: sergeant, reason: "Promotion list" });
    expect(result.changed).toHaveLength(4);
    expect(result.changed[0].change).toBe("Deputy Sheriff to CSO");
    expect(result.skipped).toEqual([expect.objectContaining({ id: people[4], reason: "Already CSO." })]);
    const [e] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.update"), eq(auditLog.entityId, people[0])));
    expect(e.reason).toBe("Promotion list");
    expect((e.before as { rankId: string }).rankId).toBe(deputyRank);
    expect((e.after as { rankId: string; bulkId: string }).rankId).toBe(sergeant);
    expect((e.after as { bulkId: string }).bulkId).toBe(result.bulkId);
  });

  test("role rules: not yourself, admin only to or from admin, never the last admin; skipped people are listed", async () => {
    const { db } = get();
    const coordRow = coordinator.userId;
    const r1 = await run(coordinator, [coordRow, people[0]], { kind: "role", role: "admin", reason: "Needs settings" });
    expect(r1.changed).toEqual([]);
    expect(new Set(r1.skipped.map((s) => s.reason))).toEqual(new Set(["Only admins can make someone an admin.", "You cannot change your own role."]));
    const r2 = await run(coordinator, [admin.userId], { kind: "role", role: "personnel", reason: "x" });
    expect(r2.skipped[0].reason).toBe("Only admins can change admin accounts.");
    // The only admin cannot be demoted, even by another admin's bulk change that includes them.
    const second = (await makeUser(db, "admin", "second@example.test")).actor;
    const r3 = await run(second, [admin.userId, second.userId], { kind: "role", role: "coordinator", reason: "Reorganized" });
    expect(r3.changed.map((p) => p.id)).toEqual([admin.userId]);
    expect(r3.skipped.map((p) => p.reason)).toEqual(["You cannot change your own role."]);
    await db.update(users).set({ role: "admin" }).where(eq(users.id, admin.userId));
    const r4 = await run(admin, [second.userId], { kind: "role", role: "coordinator", reason: "Reorganized" });
    expect(r4.changed).toHaveLength(1);
    const r5 = await run(admin, [people[0]], { kind: "role", role: "coordinator", reason: "Lead" });
    expect(r5.changed[0].change).toBe("Personnel to Coordinator");
    await db.update(users).set({ role: "personnel" }).where(eq(users.id, people[0]));
    // Demoting the last admin: refused by the rule, skipped with its message.
    const lone = await run({ ...second, role: "admin" }, [admin.userId], { kind: "role", role: "coordinator", reason: "x" });
    expect(lone.skipped[0].reason).toMatch(/At least one active admin is needed/);
  });

  test("personnel and vendors are forbidden", async () => {
    const { db } = get();
    for (const actor of [personnel, vendor]) {
      await expect(run(actor, people, { kind: "password_reset" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(db.transaction((tx) => planBulk(actor, tx, people, { kind: "password_reset" }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(db.transaction((tx) => sendStaffPasswordReset(actor, tx, people[0]))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(db.transaction((tx) => signOutEverywhere(actor, tx, people[0]))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(db.transaction((tx) => userDirectory(actor, tx))).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  test("an assistant coordinator's bulk Set shift is refused before any preview, not skipped person by person", async () => {
    const { db } = get();
    const assistant = (await makeUser(db, "assistant_coordinator", "assist-bulk@example.test")).actor;
    const shift: BulkUserAction = { kind: "shift", shiftTeamId: null, shiftTimeId: null };
    await expect(db.transaction((tx) => planBulk(assistant, tx, people, shift))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run(assistant, people, shift)).rejects.toBeInstanceOf(ForbiddenError);
    // Their other bulk changes still preview, with a deputy who lacks the flag in it (the earlier test gave it to people).
    const fresh = (await makeUser(db, "personnel", "assist-bulk-fresh@example.test")).actor.userId;
    const plan = await db.transaction((tx) => planBulk(assistant, tx, [...people, fresh], { kind: "flag_add", qualificationId: motors }));
    expect(plan.apply.map((p) => p.id)).toContain(fresh);
  });

  test("bulk change to Flexible with upcoming details lists no clashes and saves", async () => {
    const { db } = get();
    const f = await setupFixture(db, "bulkflex");
    // Alpha works every day, 4 PM to 8 PM: the 5 PM to 11 PM details below fall inside it.
    const [alpha] = await db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [evening] = await db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [flexTeam] = await db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true));
    const [flexTime] = await db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true));
    const busy = [await f.person(), await f.person()];
    for (const p of busy) {
      const d = await f.mkJob();
      await f.run(async (tx) => signUp(p, tx, d.positionId, { warningVersion: (await getSettings(tx)).signupWarningVersion, jobId: d.job.id }));
    }
    const ids = busy.map((p) => p.userId);
    // The real shift would block both sign-ups.
    const real = await db.transaction((tx) => planBulk(coordinator, tx, ids, { kind: "shift", shiftTeamId: alpha.id, shiftTimeId: evening.id }));
    expect(real.apply.map((p) => p.clashes.length)).toEqual([1, 1]);
    const action: BulkUserAction = { kind: "shift", shiftTeamId: flexTeam.id, shiftTimeId: flexTime.id };
    const plan = await db.transaction((tx) => planBulk(coordinator, tx, ids, action));
    expect(plan.summary).toBe("Set shift to Flexible");
    expect(plan.apply.map((p) => [p.change, p.clashes])).toEqual([
      ["No shift to Flexible", []],
      ["No shift to Flexible", []],
    ]);
    const result = await run(coordinator, ids, action);
    expect(result.changed).toHaveLength(2);
    const rows = await db.select({ team: users.shiftTeamId, time: users.shiftTimeId }).from(users).where(inArray(users.id, ids));
    expect(rows).toEqual([
      { team: flexTeam.id, time: flexTime.id },
      { team: flexTeam.id, time: flexTime.id },
    ]);
  });

  test("a staff password reset sends the standard reset email with a working link, audited, rate limited and never to a turned-off account", async () => {
    const { db } = get();
    mail.clear();
    await db.transaction((tx) => sendStaffPasswordReset(coordinator, tx, people[2]));
    await drain();
    const sent = mail.sent.filter((m) => m.to.includes("p2@example.test"));
    expect(sent).toHaveLength(1);
    const token = /api\/auth\/reset-password\/([\w-]+)\?callbackURL=/.exec(sent[0].text)![1];
    const [v] = await db.select().from(verifications).where(eq(verifications.identifier, `reset-password:${token}`));
    expect(v.value).toBe(people[2]);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.password_reset_sent"), eq(auditLog.entityId, people[2])));
    expect(entry.actorUserId).toBe(coordinator.userId);
    // Admin accounts: admins only.
    await expect(db.transaction((tx) => sendStaffPasswordReset(coordinator, tx, admin.userId))).rejects.toBeInstanceOf(ForbiddenError);
    // The self-service limit, per account.
    for (let i = 1; i < RESET_REQUEST_LIMIT.max; i++) await db.transaction((tx) => sendStaffPasswordReset(coordinator, tx, people[2]));
    await expect(db.transaction((tx) => sendStaffPasswordReset(coordinator, tx, people[2]))).rejects.toThrow(RESET_LIMIT_MESSAGE);
    const bulk = await run(coordinator, [people[2], people[3]], { kind: "password_reset" });
    expect(bulk.changed.map((p) => p.id)).toEqual([people[3]]);
    expect(bulk.skipped[0].reason).toBe(RESET_LIMIT_MESSAGE);
    const off = (await makeUser(db, "personnel", "gone@example.test", { active: false })).row.id;
    await expect(db.transaction((tx) => sendStaffPasswordReset(coordinator, tx, off))).rejects.toBeInstanceOf(ValidationError);
  });

  test("resend the invite only to people who have not signed in", async () => {
    const { db } = get();
    await db.update(users).set({ lastSignInAt: new Date() }).where(eq(users.id, people[0]));
    const result = await run(coordinator, [people[0], people[1]], { kind: "resend_invite" });
    expect(result.changed.map((p) => p.id)).toEqual([people[1]]);
    expect(result.skipped[0].reason).toMatch(/already signed in/);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.invite"), eq(auditLog.entityId, people[1])));
    expect((entry.after as { bulkId: string }).bulkId).toBe(result.bulkId);
  });

  test("sign them out everywhere ends their sessions, audited, never one's own", async () => {
    const { db } = get();
    const later = new Date(Date.now() + 86_400_000);
    await db.insert(sessions).values([
      { userId: people[1], token: "s1", expiresAt: later },
      { userId: people[1], token: "s2", expiresAt: later },
    ]);
    expect(await db.transaction((tx) => signOutEverywhere(coordinator, tx, people[1]))).toBe(2);
    const open = (await db.select().from(sessions).where(eq(sessions.userId, people[1]))).filter((s) => s.expiresAt > new Date());
    expect(open).toEqual([]);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.sign_out_everywhere"), eq(auditLog.entityId, people[1])));
    expect(entry.after).toEqual({ sessionsEnded: 2 });
    await expect(db.transaction((tx) => signOutEverywhere(coordinator, tx, coordinator.userId))).rejects.toBeInstanceOf(ValidationError);
  });

  test("staff edit the mailing address with the Profile's check, audited", async () => {
    const { db } = get();
    await db.transaction((tx) => updateMailingAddressFor(coordinator, tx, people[3], "  40 Bay St, Bayside, FL 32400 "));
    const [u] = await db.select().from(users).where(eq(users.id, people[3]));
    expect(u.mailingAddress).toBe("40 Bay St, Bayside, FL 32400");
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.contact_update"), eq(auditLog.entityId, people[3])));
    expect(entry.before).toEqual({ mailingAddress: "12 Gulf Ave, Bayside, FL 32400" });
    await expect(db.transaction((tx) => updateMailingAddressFor(coordinator, tx, people[3], "x".repeat(501)))).rejects.toBeInstanceOf(ValidationError);
    await expect(db.transaction((tx) => updateMailingAddressFor(coordinator, tx, admin.userId, "1 A St, B, FL 32400"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a person whose transaction fails before the read is reported as skipped, and the rest still change", async () => {
    const { db } = get();
    const a = (await makeUser(db, "personnel", "txfail-a@example.test")).row.id;
    const b = (await makeUser(db, "personnel", "txfail-b@example.test")).row.id;
    const [first] = (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [a, b]))).sort((x, y) => x.name.localeCompare(y.name));
    let calls = 0;
    // The first transaction loads the people; the next is the first person's, which fails before it reads them.
    const failing: typeof runTx = (fn) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error("connection lost")) : runTx(fn);
    };
    const r = await runBulk(admin, failing, [a, b], { kind: "flag_add", qualificationId: k9 });
    expect(r.skipped).toEqual([expect.objectContaining({ id: first.id, reason: "This could not be changed. Try again." })]);
    expect(r.changed.map((p) => p.id)).toEqual([a, b].filter((id) => id !== first.id));
  });

  test("a staff password reset waits for a deactivation in progress, then is refused", async () => {
    const { db } = get();
    const target = (await makeUser(db, "personnel", "race-reset@example.test")).row.id;
    let reset: Promise<void> | undefined;
    await db.transaction(async (tx) => {
      await tx.update(users).set({ active: false }).where(eq(users.id, target));
      reset = db.transaction((t2) => sendStaffPasswordReset(admin, t2, target));
      reset.catch(() => {});
      // Commit only once the reset is waiting on the person's row: it has not read it before this deactivation.
      await waitForLockWaits(db);
    });
    await expect(reset!).rejects.toThrow("This account is turned off");
    const tokens = await db.select().from(verifications).where(eq(verifications.value, target));
    expect(tokens).toEqual([]);
  });
});

