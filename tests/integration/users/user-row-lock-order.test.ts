import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "./helpers";
import { sessions, shiftTeams, shiftTimes } from "@/db/schema";
import { requestShift } from "@/domain/shifts/shift-requests";
import { signOutEverywhere } from "@/domain/users/staff-access";

/**
 * A user row locked for a check stays open to foreign-key checks (FOR NO KEY UPDATE), so two assistants acting on
 * each other at once never deadlock on the alert or audit entry that refers to the other.
 */
describe("two assistants acting on each other at once", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let seq = 0;
  const assistant = async () => (await makeUser(get().db, "assistant_coordinator", `urlo-asst${seq++}@example.test`)).actor;
  const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);

  test("two shift requests, each alerting the other assistant, never deadlock", async () => {
    const { db } = get();
    const [team] = await db.insert(shiftTeams).values({ name: "Bravo", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [time] = await db.insert(shiftTimes).values({ label: "6 AM to 2 PM", startTime: "06:00", endTime: "14:00" }).returning();
    const [a, b] = [await assistant(), await assistant()];
    const ask = (who: typeof a) => settle(db.transaction((tx) => requestShift(who, tx, { shiftTeamId: team.id, shiftTimeId: time.id, wantedOn: "2035-01-04" })));
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // Each request locks its own row, then waits on the team until both have.
      await tx.select().from(shiftTeams).where(eq(shiftTeams.id, team.id)).for("update");
      const one = ask(a);
      await waitForLockWaits(db, 1);
      const two = ask(b);
      await waitForLockWaits(db, 2);
      results = Promise.all([one, two]);
    });
    expect(await results).toEqual(["done", "done"]);
  });

  test("signing each other out everywhere never deadlocks", async () => {
    const { db } = get();
    const [a, b] = [await assistant(), await assistant()];
    const later = new Date(Date.now() + 3_600_000);
    const own = await db.insert(sessions).values([{ userId: a.userId, token: `urlo-a${seq}`, expiresAt: later }, { userId: b.userId, token: `urlo-b${seq}`, expiresAt: later }]).returning();
    const signOut = (actor: typeof a, target: typeof a) => settle(db.transaction((tx) => signOutEverywhere(actor, tx, target.userId)));
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // Each locks the other's row, then waits on the other's session until both have.
      for (const s of own) await tx.select().from(sessions).where(eq(sessions.id, s.id)).for("update");
      const one = signOut(a, b);
      await waitForLockWaits(db, 1);
      const two = signOut(b, a);
      await waitForLockWaits(db, 2);
      results = Promise.all([one, two]);
    });
    expect(await results).toEqual(["done", "done"]);
  });
});
