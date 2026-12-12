import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { users } from "@/db/schema";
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
});
