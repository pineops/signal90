import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useEmailQueue } from "../../setup/email-queue";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { notifications } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { allStaffAudience, audienceExceptOwner, audienceFor } from "@/domain/notifications/audiences";
import { requestHireDate } from "@/domain/users/hire-date";
import { sendMessage } from "@/domain/messages/messages";

describe("staff audiences follow the catalog groups", () => {
  const get = useTestDb();
  // sendMessage starts the pg-boss producer: stopped before the database is.
  useEmailQueue(get);
  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  let asst: Actor;
  let asst2: Actor;
  let coord: Actor;
  let admin: Actor;
  let deputy: Actor;
  let gone: Actor;
  let vendor: Actor;

  beforeAll(async () => {
    const db = get().db;
    asst = (await makeUser(db, "assistant_coordinator", "aud-asst@example.test")).actor;
    asst2 = (await makeUser(db, "assistant_coordinator", "aud-asst2@example.test")).actor;
    coord = (await makeUser(db, "coordinator", "aud-coord@example.test")).actor;
    admin = (await makeUser(db, "admin", "aud-admin@example.test")).actor;
    deputy = (await makeUser(db, "personnel", "aud-deputy@example.test")).actor;
    gone = (await makeUser(db, "assistant_coordinator", "aud-gone@example.test", { active: false })).actor;
    vendor = (await makeUser(db, "vendor", "aud-vendor@example.test")).actor;
  });

  const inboxOf = async (type: string) =>
    new Set((await get().db.select({ userId: notifications.userId }).from(notifications).where(eq(notifications.type, type))).map((r) => r.userId));

  test("an alert listed for all staff groups reaches assistants, coordinators and admins", async () => {
    expect(new Set(await run((tx) => audienceFor(tx, "invoice.review_waiting")))).toEqual(new Set([asst.userId, asst2.userId, coord.userId, admin.userId]));
  });

  test("the catalog audience for the access review reminder leaves out assistants", async () => {
    const ids = await run((tx) => audienceFor(tx, "access_review.reminder"));
    expect(ids).not.toContain(asst.userId);
    expect(new Set(ids)).toEqual(new Set([coord.userId, admin.userId]));
  });

  test("an assistant's own date of hire request alert goes to everyone else on staff, not to them", async () => {
    await run((tx) => requestHireDate(asst, tx, { hireDate: "2015-01-05" }));
    expect(await inboxOf("hire_date_request.new")).toEqual(new Set([asst2.userId, coord.userId, admin.userId]));
  });

  test("an alert about an assistant's own invoice leaves them out; a coordinator's own stays in", async () => {
    const forAsst = await run((tx) => audienceExceptOwner(tx, "invoice.review_waiting", asst.userId));
    expect(new Set(forAsst)).toEqual(new Set([asst2.userId, coord.userId, admin.userId]));
    expect(await run((tx) => audienceExceptOwner(tx, "invoice.review_waiting", coord.userId))).toContain(coord.userId);
  });

  test("a deputy's message to Coordinators reaches assistant coordinators", async () => {
    const m = await run((tx) => sendMessage(deputy, tx, { audiences: [{ kind: "coordinators" }], subject: "Question", body: "Who covers Friday?" }));
    const rows = await get()
      .db.select({ userId: notifications.userId })
      .from(notifications)
      .where(and(eq(notifications.type, "message.received"), eq(notifications.link, `/messages/${m.id}`)));
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([asst.userId, asst2.userId, coord.userId, admin.userId]));
  });

  test("inactive and vendor accounts are never in a staff audience", async () => {
    const all = await run((tx) => allStaffAudience(tx));
    const listed = await run((tx) => audienceFor(tx, "vendor.request_submitted"));
    for (const ids of [all, listed]) {
      expect(ids).not.toContain(gone.userId);
      expect(ids).not.toContain(vendor.userId);
      expect(ids).not.toContain(deputy.userId);
    }
    expect(new Set(all)).toEqual(new Set([asst.userId, asst2.userId, coord.userId, admin.userId]));
  });
});
