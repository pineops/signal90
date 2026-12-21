import { describe, expect, test } from "vitest";
import { and, eq, or, like } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { verifications } from "@/db/schema";
import { signOutEverywhere } from "@/domain/users/staff-access";

describe("staff sign a person out everywhere", () => {
  const get = useTestDb();

  test("it forgets their trusted devices and ends pending sign-in codes, and only theirs", async () => {
    const { db } = get();
    const coord = await makeUser(db, "coordinator", "staff-out-coord@example.test");
    const a = await makeUser(db, "personnel", "staff-out-a@example.test");
    const b = await makeUser(db, "personnel", "staff-out-b@example.test");
    const expiresAt = new Date(Date.now() + 86_400_000);
    await db.insert(verifications).values(
      [a, b].flatMap((p, i) => [
        { identifier: `trust-device-staff-out-${i}`, value: p.actor.userId, expiresAt },
        { identifier: `2fa-staff-out-${i}`, value: p.actor.userId, expiresAt },
      ]),
    );
    const held = (userId: string) =>
      db.select().from(verifications).where(and(eq(verifications.value, userId), or(like(verifications.identifier, "trust-device-%"), like(verifications.identifier, "2fa-%"))));

    await db.transaction((tx) => signOutEverywhere(coord.actor, tx, a.actor.userId));
    expect(await held(a.actor.userId)).toEqual([]);
    expect(await held(b.actor.userId)).toHaveLength(2);
  });
});
