import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { auditLog, notifications, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { updateSettings, type SettingsPatch } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { createW9Request, readW9Lock, w9RequestDetail } from "@/domain/w9/requests";
import { recordW9Received, recordW9sReceived, removeReceivedW9 } from "@/domain/w9/received";
import { approvedW9, currentW9, OWN_W9_REVIEW, pendingW9Reviews, readW9, reviewW9, uploadW9 } from "@/domain/w9/w9";
import { createLocalStorage } from "@/lib/storage/local";
import type { Storage } from "@/lib/storage";
import { giveApprovedW9 } from "./helpers";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("received ".repeat(20))]);
const EMAIL = "w9@example.test";
const NOW = agencyInstant(2027, 3, 10, 10, 0);
const ASKED = agencyInstant(2027, 1, 5, 10, 0);

describe("W-9s recorded as received", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let storage: Storage;
  let admin: Actor;

  beforeAll(async () => {
    f = await setupFixture(get().db, "recv");
    storage = createLocalStorage(await mkdtemp(join(tmpdir(), "extra-duty-w9-recv-")));
    admin = (await makeUser(get().db, "admin", "w9-recv-admin@example.test")).actor;
  });

  const save = (patch: SettingsPatch) => f.run((tx) => updateSettings(admin, tx, patch));
  const outside = () => save({ w9Storage: "outside", w9Email: EMAIL });
  afterEach(() => save({ w9Enabled: true, w9Storage: "app", w9Email: "" }));

  const audits = (action: string, entityId: string) => get().db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.entityId, entityId)));

  test("recording a W-9 as received puts it on file with the signed date and unlocks sign-ups", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    expect((await f.run((tx) => readW9Lock(tx, me.userId, NOW))).locked).toBe(true);
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    expect((await f.run((tx) => readW9Lock(tx, me.userId, NOW))).locked).toBe(false);
    const w9 = await f.run((tx) => approvedW9(tx, me.userId));
    expect(w9).toMatchObject({ id: w9Id, signedOn: "2027-02-01", source: "received", fileId: null, status: "approved", current: true, reviewedBy: f.coord.userId, uploadedBy: f.coord.userId });
    expect(w9!.uploadedAt).toEqual(NOW);
    expect(w9!.reviewedAt).toEqual(NOW);
    const [note] = await get().db.select().from(notifications).where(and(eq(notifications.userId, me.userId), eq(notifications.type, "w9.approved")));
    expect(note.body).toBe("Your W-9 signed Feb 1, 2027 is on file.");
    expect(note.link).toBe("/profile#w9");
    expect(await audits("w9.received", w9Id)).toHaveLength(1);
  });

  test("refused unless W-9s are kept outside, and for a future signed date or a deputy", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await expect(f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW))).rejects.toThrow("W-9s are recorded as received only when they are kept outside Signal 90.");
    await outside();
    await expect(f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-03-11", NOW))).rejects.toThrow("The signature date cannot be in the future.");
    await expect(f.run((tx) => recordW9Received(f.coord, tx, me.userId, "", NOW))).rejects.toBeInstanceOf(ValidationError);
    await expect(f.run((tx) => recordW9Received(me, tx, me.userId, "2027-02-01", NOW))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, me.userId))).toHaveLength(0);
  });

  test("a received W-9 answers a renewal request by when it was recorded, not its signed date", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const req = await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2027-01-31" }, ASKED));
    await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2026-01-02", NOW));
    const { people } = await f.run((tx) => w9RequestDetail(f.coord, tx, req.id));
    expect(people.map((p) => p.status)).toEqual(["done"]);
  });

  test("recording received supersedes a pending upload, which leaves the review queue", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage));
    expect((await f.run((tx) => pendingW9Reviews(tx))).map((p) => p.userId)).toContain(me.userId);
    await outside();
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    expect((await f.run((tx) => pendingW9Reviews(tx))).map((p) => p.userId)).not.toContain(me.userId);
    expect((await f.run((tx) => currentW9(tx, me.userId)))!.id).toBe(w9Id);
    expect(await get().db.select().from(w9s).where(and(eq(w9s.userId, me.userId), eq(w9s.current, true)))).toHaveLength(1);
  });

  test("an assistant coordinator recording a batch skips their own W-9 with the reason and records the rest", async () => {
    const asst = (await makeUser(get().db, "assistant_coordinator", "w9-recv-asst@example.test", {}, { w9: false })).actor;
    const deputy = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const req = await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [asst.userId, deputy.userId] }, dueOn: "2027-01-31" }, ASKED));
    const r = await f.run((tx) => recordW9sReceived(asst, tx, req.id, [asst.userId, deputy.userId], "2027-02-01", NOW));
    expect(r).toEqual({ recorded: 1, skipped: [{ userId: asst.userId, reason: OWN_W9_REVIEW }] });
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, asst.userId))).toHaveLength(0);
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, deputy.userId))).toHaveLength(1);
  });

  test("an assistant coordinator cannot remove the received record of their own W-9; another assistant can", async () => {
    const asst = (await makeUser(get().db, "assistant_coordinator", "w9-recv-asst-rm@example.test", {}, { w9: false })).actor;
    const other = (await makeUser(get().db, "assistant_coordinator", "w9-recv-asst-rm2@example.test")).actor;
    await outside();
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, asst.userId, "2027-02-01", NOW));
    await expect(f.run((tx) => removeReceivedW9(asst, tx, w9Id, "Mine", NOW))).rejects.toThrow(OWN_W9_REVIEW);
    await f.run((tx) => removeReceivedW9(other, tx, w9Id, "Wrong date", NOW));
    expect((await get().db.select().from(w9s).where(eq(w9s.id, w9Id)))[0].status).toBe("rejected");
  });

  test("a batch records each person on the request once, skipping people already on file since it", async () => {
    const a = await f.person("Deputy Sheriff", { w9: false });
    const b = await f.person("Deputy Sheriff", { w9: false });
    const c = await f.person("Deputy Sheriff", { w9: false });
    const other = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const req = await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [a.userId, b.userId, c.userId] }, dueOn: "2027-01-31" }, ASKED));
    await f.run((tx) => recordW9Received(f.coord, tx, b.userId, "2027-01-20", agencyInstant(2027, 1, 20, 9, 0)));
    const r = await f.run((tx) => recordW9sReceived(f.coord, tx, req.id, [a.userId, b.userId, other.userId, a.userId], "2027-02-01", NOW));
    expect(r).toEqual({ recorded: 1, skipped: [] });
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, a.userId))).toHaveLength(1);
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, b.userId))).toHaveLength(1);
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, other.userId))).toHaveLength(0);
    const { people } = await f.run((tx) => w9RequestDetail(f.coord, tx, req.id));
    expect(people.find((p) => p.userId === c.userId)!.status).toBe("missing");
    const [row] = await get().db.select().from(w9s).where(eq(w9s.userId, a.userId));
    expect(await audits("w9.received", row.id)).toHaveLength(1);
    await expect(f.run((tx) => recordW9sReceived(f.coord, tx, req.id, [a.userId], "2027-02-01", NOW))).resolves.toEqual({ recorded: 0, skipped: [] });
  });

  test("removing a mistaken received record lets an older approved W-9 count again", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const older = await giveApprovedW9(get().db, me.userId, { signedOn: "2026-01-15", uploadedAt: agencyInstant(2026, 1, 15, 9, 0) });
    await outside();
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    expect((await f.run((tx) => approvedW9(tx, me.userId)))!.id).toBe(w9Id);
    await expect(f.run((tx) => removeReceivedW9(f.coord, tx, w9Id, "  ", NOW))).rejects.toThrow("Enter a reason.");
    await f.run((tx) => removeReceivedW9(f.coord, tx, w9Id, "Recorded for the wrong person", NOW));
    expect((await f.run((tx) => approvedW9(tx, me.userId)))!.id).toBe(older);
    expect((await f.run((tx) => readW9Lock(tx, me.userId, NOW))).locked).toBe(false);
    const [row] = await get().db.select().from(w9s).where(eq(w9s.id, w9Id));
    expect(row).toMatchObject({ status: "rejected", rejectReason: "Recorded for the wrong person", current: true });
    const [note] = await get().db.select().from(notifications).where(and(eq(notifications.userId, me.userId), eq(notifications.type, "w9.rejected")));
    // The older W-9 still counts, so no new one is asked for.
    expect(note.body).toBe("Your W-9 record was removed: Recorded for the wrong person. An earlier W-9 is still on file.");
    expect(await audits("w9.received_removed", w9Id)).toHaveLength(1);
    await expect(f.run((tx) => removeReceivedW9(f.coord, tx, w9Id, "Again", NOW))).rejects.toBeInstanceOf(ValidationError);
    await expect(f.run((tx) => removeReceivedW9(f.coord, tx, older, "Not a received one", NOW))).rejects.toBeInstanceOf(ValidationError);
  });

  test("removing a received record after switching to uploaded tells the person to upload", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    await save({ w9Storage: "app" });
    await f.run((tx) => removeReceivedW9(f.coord, tx, w9Id, "Wrong person", NOW));
    const [row] = await get().db.select().from(w9s).where(eq(w9s.id, w9Id));
    expect(row).toMatchObject({ status: "rejected", rejectReason: "Wrong person" });
    const [note] = await get().db.select().from(notifications).where(and(eq(notifications.userId, me.userId), eq(notifications.type, "w9.rejected")));
    expect(note.body).toBe("Your W-9 record was removed: Wrong person. Upload a new W-9 on your Profile.");
  });

  test("rejecting an upload from before the switch tells the person to send their W-9 to the address, not to upload", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const up = await f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage));
    await outside();
    await f.run((tx) => reviewW9(f.coord, tx, up.id, { decision: "reject", reason: "Not signed" }, NOW));
    const [note] = await get().db.select().from(notifications).where(and(eq(notifications.userId, me.userId), eq(notifications.type, "w9.rejected")));
    expect(note.body).toBe(`Your W-9 was not approved: Not signed. Send your W-9 to ${EMAIL}.`);
  });

  test("rejecting an upload while uploaded tells the person to upload a new one", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const up = await f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage));
    await f.run((tx) => reviewW9(f.coord, tx, up.id, { decision: "reject", reason: "Not signed" }, NOW));
    const [note] = await get().db.select().from(notifications).where(and(eq(notifications.userId, me.userId), eq(notifications.type, "w9.rejected")));
    expect(note.body).toBe("Your W-9 was not approved: Not signed. Upload a new W-9 on your Profile.");
  });

  test("a coordinator recording or removing their own W-9 is marked as their own record in the audit log", async () => {
    const other = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const own = await f.run((tx) => recordW9Received(f.coord, tx, f.coord.userId, "2027-02-01", NOW));
    const theirs = await f.run((tx) => recordW9Received(f.coord, tx, other.userId, "2027-02-01", NOW));
    const after = async (action: string, id: string) => ((await audits(action, id))[0].after as { ownRecord?: true }).ownRecord;
    expect(await after("w9.received", own.w9Id)).toBe(true);
    expect(await after("w9.received", theirs.w9Id)).toBeUndefined();
    await f.run((tx) => removeReceivedW9(f.coord, tx, own.w9Id, "Wrong date", NOW));
    await f.run((tx) => removeReceivedW9(f.coord, tx, theirs.w9Id, "Wrong date", NOW));
    expect(await after("w9.received_removed", own.w9Id)).toBe(true);
    expect(await after("w9.received_removed", theirs.w9Id)).toBeUndefined();
  });

  test("only coordinators and admins record a batch or remove a record, and an unknown request is refused", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const vendor = (await makeUser(get().db, "vendor", "w9-recv-vendor@example.test")).actor;
    await outside();
    const req = await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2027-01-31" }, ASKED));
    for (const who of [me, vendor]) {
      await expect(f.run((tx) => recordW9sReceived(who, tx, req.id, [me.userId], "2027-02-01", NOW))).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, me.userId))).toHaveLength(0);
    const unknown = "00000000-0000-7000-8000-000000000000";
    await expect(f.run((tx) => recordW9sReceived(f.coord, tx, unknown, [me.userId], "2027-02-01", NOW))).rejects.toThrow(new NotFoundError("W-9 request not found."));
    const { w9Id } = await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    for (const who of [me, vendor]) await expect(f.run((tx) => removeReceivedW9(who, tx, w9Id, "Mine", NOW))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await f.run((tx) => approvedW9(tx, me.userId)))!.id).toBe(w9Id);
  });

  test("two batch saves for the same person at once record them once", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    const req = await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2027-01-31" }, ASKED));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let saved!: () => void;
    const firstSaved = new Promise<void>((r) => (saved = r));
    // The first save has recorded the person and holds them, uncommitted, until released.
    const first = get().db.transaction(async (tx) => {
      const r = await recordW9sReceived(f.coord, tx, req.id, [me.userId], "2027-02-01", NOW);
      saved();
      await held;
      return r;
    });
    await Promise.race([firstSaved, first]);
    const second = f.run((tx) => recordW9sReceived(admin, tx, req.id, [me.userId], "2027-02-01", NOW));
    try {
      await waitForLockWaits(get().db);
    } finally {
      release();
    }
    expect(await first).toEqual({ recorded: 1, skipped: [] });
    expect(await second).toEqual({ recorded: 0, skipped: [] });
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, me.userId))).toHaveLength(1);
  });

  test("a switch away from Kept outside waits for a receipt being recorded, so it never lands under the new mode", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let recorded!: () => void;
    const firstRecorded = new Promise<void>((r) => (recorded = r));
    const record = get().db.transaction(async (tx) => {
      const r = await recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW);
      recorded();
      await held;
      return r;
    });
    await Promise.race([firstRecorded, record]);
    const toUploaded = f.run((tx) => updateSettings(admin, tx, { w9Storage: "app" }));
    try {
      await waitForLockWaits(get().db);
    } finally {
      release();
    }
    await record;
    await toUploaded;
    expect(await f.run((tx) => currentW9(tx, me.userId))).toMatchObject({ source: "received", status: "approved" });
  });

  test("reading a W-9 recorded as received says Signal 90 holds no file", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await outside();
    await f.run((tx) => recordW9Received(f.coord, tx, me.userId, "2027-02-01", NOW));
    const none = new NotFoundError("This W-9 was recorded as received. Signal 90 holds no file.");
    await expect(f.run((tx) => readW9(me, tx, me.userId, storage))).rejects.toThrow(none);
    await expect(f.run((tx) => readW9(f.coord, tx, me.userId, storage))).rejects.toThrow(none);
  });
});
