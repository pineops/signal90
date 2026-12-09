import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { notificationPrefs } from "@/db/schema";

describe("migration 0063: the old ops plan switch carries over", () => {
  const get = useTestDb();

  test("a person who turned off 'An ops plan is due' has due soon and overdue off too", async () => {
    const { db } = get();
    const { actor } = await makeUser(db, "personnel", "prefs-migration@example.test");
    await db.insert(notificationPrefs).values({ userId: actor.userId, type: "ops_plan.due", email: false, push: false });
    await db.execute(sql.raw(readFileSync(join(process.cwd(), "src/db/migrations/0063_ops_plan_alert_prefs.sql"), "utf8")));
    for (const type of ["ops_plan.due_soon", "ops_plan.overdue"]) {
      const [row] = await db.select().from(notificationPrefs).where(and(eq(notificationPrefs.userId, actor.userId), eq(notificationPrefs.type, type)));
      expect(row).toMatchObject({ email: false, push: false });
    }
  });
});
