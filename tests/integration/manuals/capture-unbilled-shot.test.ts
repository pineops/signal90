import { beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { assignments, jobs, users, vendorHolds } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { unbilledWork } from "@/domain/users/departure";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

vi.stubEnv("DEMO_PASSWORD", "unit-test-password");
const { SHOTS } = await import("../../../scripts/capture/shots");

/**
 * The Users and ranks screenshot of a deputy's Not billed yet: the capture picks the account in the database, and the
 * page shows the heading only when the account has work billing accepts (loadUnbilledWhere), so the pick follows the
 * same rules.
 */
describe("the capture's pick of a deputy with work not billed yet", () => {
  const get = useTestDb();
  useEmailQueue(get);
  const shot = SHOTS.find((s) => s.chapter === "24-users-and-ranks" && s.step === 6)!;
  let held: Actor;
  let plain: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    const fx = await setupFixture(db, "cap");
    held = await fx.person();
    plain = await fx.person();
    // Sorted first by name, but its only ended detail is on a vendor hold placed before the detail started.
    await db.update(users).set({ name: "Aaron Held" }).where(eq(users.id, held.userId));
    await db.update(users).set({ name: "Zed Plain" }).where(eq(users.id, plain.userId));
    // The capture runs against the clock, so both details ended a week ago.
    const ended = async (vendor: string, userId: string) => {
      const { job, positionId } = await fx.mkJob({ vendor });
      const startAt = new Date(Date.now() - 7 * 86_400_000);
      await db.update(jobs).set({ startAt, endAt: new Date(startAt.getTime() + 6 * 3_600_000) }).where(eq(jobs.id, job.id));
      await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId, status: "signed_up" });
      return startAt;
    };
    const heldStart = await ended(fx.otherVendorId, held.userId);
    await db.insert(vendorHolds).values({ vendorId: fx.otherVendorId, placedAt: new Date(heldStart.getTime() - 3_600_000), reason: "Unpaid invoices" });
    await ended(fx.vendorId, plain.userId);
  });

  test("passes over an account whose only ended work is held, and opens one with work billing accepts", async () => {
    const { db } = get();
    const now = new Date();
    expect(await db.transaction((tx) => unbilledWork(tx, held.userId, now))).toEqual([]);
    expect(await db.transaction((tx) => unbilledWork(tx, plain.userId, now))).toHaveLength(1);

    const visited: string[] = [];
    const locator = { getByRole: () => locator, waitFor: () => Promise.resolve() };
    const page = {
      goto: (url: string) => {
        visited.push(url);
        return Promise.resolve(null);
      },
      getByRole: () => locator,
    };
    const query = async (sql: string, params?: unknown[]) => (await db.$client.query(sql, params)).rows;
    await shot.go(page as never, { size: "desktop", source: "staging", query: query as never });
    expect(visited).toEqual([`/admin/users/${plain.userId}`]);
  });
});
