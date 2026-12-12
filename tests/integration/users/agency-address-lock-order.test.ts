import { describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { setupFixture, HOUR } from "../assignments/helpers";
import { assignments, spotGiveaways, users } from "@/db/schema";
import { assignPerson } from "@/domain/assignments/coordinator";
import { updateSettings } from "@/domain/settings/settings";
import { agencyAddressTargets, setAllToAgencyAddress } from "@/domain/users/staff-access";
import { getUserForUpdate, updateUser } from "@/domain/users/users";

const AGENCY = "1 Agency Way\nPine Harbor, FL 32401";

describe("setting every account to the agency address while a deputy is saved", () => {
  const get = useTestDb();

  test("never deadlocks with a save that sends the deputy's role, when the deputy sorts before an admin", async () => {
    const { db } = get();
    // Made first, so the deputy's id sorts before every admin's.
    const deputy = await makeUser(db, "personnel", "aalo-dep@example.test", { mailingAddress: "9 Home St, Pine Harbor, FL 32401" });
    const admin = (await makeUser(db, "admin", "aalo-admin@example.test", { mailingAddress: "3 Admin Ct, Pine Harbor, FL 32401" })).actor;
    expect(deputy.row.id < admin.userId).toBe(true);
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const preview = await db.transaction((tx) => agencyAddressTargets(admin, tx));
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);

    let releaseRow!: () => void;
    const rowGate = new Promise<void>((resolve) => (releaseRow = resolve));
    let rowTaken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (rowTaken = resolve));
    // Another transaction holds the deputy's row, so both changes queue on it: the agency address first.
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, deputy.row.id);
      rowTaken();
      await rowGate;
    });
    let bulk: Promise<unknown> | undefined;
    let save: Promise<unknown> | undefined;
    try {
      await rowHeld;
      bulk = settle(db.transaction((tx) => setAllToAgencyAddress(admin, tx, preview)));
      await waitForLockWaits(db, 1);
      save = settle(db.transaction((tx) => updateUser(admin, tx, deputy.row.id, { role: "personnel", name: "Saved deputy" })));
      await waitForLockWaits(db, 2);
    } finally {
      releaseRow();
      await Promise.allSettled([holder, bulk, save]);
    }
    expect(await Promise.all([bulk, save])).toEqual(["done", "done"]);
    const [row] = await db.select({ name: users.name, address: users.mailingAddress }).from(users).where(eq(users.id, deputy.row.id));
    expect(row).toEqual({ name: "Saved deputy", address: AGENCY });
  });

  test("never deadlocks with an assistant's assign onto a position where a deputy and an admin offer spots", async () => {
    const { db } = get();
    const f = await setupFixture(db, "aalp");
    // Made in this order, so the giving deputy's id sorts before the giving admin's.
    const giver = await f.person();
    const admin = (await makeUser(db, "admin", "aalp-admin@example.test")).actor;
    const asst = (await makeUser(db, "assistant_coordinator", "aalp-asst@example.test")).actor;
    const taker = await f.person();
    expect(giver.userId < admin.userId).toBe(true);
    await db.update(users).set({ mailingAddress: "9 Home St, Pine Harbor, FL 32401" }).where(eq(users.id, giver.userId));
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const d = await f.mkJob({ count: 3 });
    const now = new Date(d.job.startAt.getTime() - 72 * HOUR);
    for (const u of [giver, admin]) {
      const [a] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: u.userId, status: "signed_up" }).returning();
      await db.insert(spotGiveaways).values({ assignmentId: a.id, jobPositionId: d.positionId, reason: "Plans changed" });
    }
    const preview = await db.transaction((tx) => agencyAddressTargets(f.coord, tx));
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);

    let releaseRow!: () => void;
    const rowGate = new Promise<void>((resolve) => (releaseRow = resolve));
    let rowTaken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (rowTaken = resolve));
    // Another transaction holds the giving deputy's row: the assign, holding the givers' locks, waits to read their
    // roles; the agency address then queues behind it.
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, giver.userId);
      rowTaken();
      await rowGate;
    });
    let assign: Promise<unknown> | undefined;
    let bulk: Promise<unknown> | undefined;
    try {
      await rowHeld;
      assign = settle(db.transaction((tx) => assignPerson(asst, tx, d.positionId, taker.userId, { notify: false, now })));
      await waitForLockWaits(db, 1);
      bulk = settle(db.transaction((tx) => setAllToAgencyAddress(f.coord, tx, preview)));
      await waitForLockWaits(db, 2);
    } finally {
      releaseRow();
      await Promise.allSettled([holder, assign, bulk]);
    }
    expect(await Promise.all([assign, bulk])).toEqual(["done", "done"]);
    const [row] = await db.select({ address: users.mailingAddress }).from(users).where(eq(users.id, giver.userId));
    expect(row.address).toBe(AGENCY);
    expect(await db.select().from(assignments).where(and(eq(assignments.jobPositionId, d.positionId), eq(assignments.userId, taker.userId)))).toHaveLength(1);
  });

  test("an account it is setting stays open to a foreign-key check (it locks with no key update)", async () => {
    const { db } = get();
    const admin = (await makeUser(db, "admin", "aalk-admin@example.test")).actor;
    const first = await makeUser(db, "personnel", "aalk-first@example.test", { mailingAddress: "9 Home St, Pine Harbor, FL 32401" });
    // Made last, so it sorts after every other account the agency address changes.
    const last = await makeUser(db, "personnel", "aalk-last@example.test", { mailingAddress: "5 Late Rd, Pine Harbor, FL 32401" });
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: AGENCY } }));
    const preview = await db.transaction((tx) => agencyAddressTargets(admin, tx));
    let releaseRow!: () => void;
    const rowGate = new Promise<void>((resolve) => (releaseRow = resolve));
    let rowTaken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (rowTaken = resolve));
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, last.row.id);
      rowTaken();
      await rowGate;
    });
    let bulk: Promise<unknown> | undefined;
    let check: Promise<unknown> | undefined;
    let probe: unknown;
    try {
      await rowHeld;
      // The agency address has locked the earlier accounts and waits on the last one.
      bulk = db.transaction((tx) => setAllToAgencyAddress(admin, tx, preview));
      await waitForLockWaits(db, 1);
      // What a foreign-key check takes on the person a new row refers to.
      check = db.transaction((tx) => tx.select({ id: users.id }).from(users).where(eq(users.id, first.row.id)).for("key share")).then(() => "done");
      probe = await Promise.race([check, waitForLockWaits(db, 2, 3000).then(() => "waited")]);
    } finally {
      releaseRow();
      await Promise.allSettled([holder, bulk, check]);
    }
    expect(probe).toBe("done");
    await bulk;
  });
});
