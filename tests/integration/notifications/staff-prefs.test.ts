import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

const push = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ ...push, default: push }));

import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { notificationPrefs, notifications, pushSubscriptions, users } from "@/db/schema";
import type { Actor, Role } from "@/domain/actor";
import { saveAgencyNotifications } from "@/domain/notifications/agency";
import { decodeNotifyJob, emit, type NotifyJob } from "@/domain/notifications/notify";
import { personalAlertTypes } from "@/domain/notifications/personal";
import { setAllPreferences, setPreference } from "@/domain/notifications/prefs";
import type { NotificationType } from "@/domain/notifications/types";
import { alertSettings } from "@/domain/personnel/views";
import { updateSettings } from "@/domain/settings/settings";
import { EMAIL_QUEUE, NOTIFY_EMAIL_QUEUE, NOTIFY_PUSH_QUEUE } from "@/jobs/boss";
import { byText } from "@/lib/sort";

describe("staff members' own alert choices", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  let n = 0;
  let admin: Actor;

  const person = async (role: Role) => {
    const u = await makeUser(get().db, role, `sp${++n}@example.test`);
    await get().db.insert(pushSubscriptions).values({ userId: u.row.id, endpoint: `https://fcm.googleapis.com/fcm/send/${u.row.id}`, keys: { p256dh: "k", auth: "a" } });
    return u;
  };
  const run = (type: NotificationType, recipients: string[]) => get().db.transaction((tx) => emit(tx, { type, recipients, title: "T", body: "B", link: "/x" }));
  const inbox = async (userId: string, type: NotificationType) =>
    (await get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)))).length;
  /** Queued notify jobs per user: how many email and push jobs each has. */
  const queued = async (userId: string) => {
    const rows = (await get().db.execute(sql`select name, data from pgboss.job where name in (${NOTIFY_EMAIL_QUEUE}, ${NOTIFY_PUSH_QUEUE})`)).rows as Array<{ name: string; data: NotifyJob }>;
    const mine = rows.filter((r) => decodeNotifyJob(r.data).userId === userId);
    return { email: mine.filter((r) => r.name === NOTIFY_EMAIL_QUEUE).length, push: mine.filter((r) => r.name === NOTIFY_PUSH_QUEUE).length };
  };
  const prefsOf = (userId: string) => get().db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
  const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));

  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "sp-admin@example.test")).actor;
  });

  beforeEach(async () => {
    await get().db.execute(sql`update settings set value = value - 'notificationChannels'`);
    await setW9s(true);
    await drain();
    await get().db.execute(sql`delete from pgboss.job where name in (${NOTIFY_EMAIL_QUEUE}, ${NOTIFY_PUSH_QUEUE}, ${EMAIL_QUEUE})`);
  });

  test("a coordinator turns off email for invoices waiting for review and gets the inbox row only", async () => {
    const coord = await person("coordinator");
    await get().db.transaction((tx) => setPreference(coord.actor, tx, "invoice.review_waiting", { email: false, push: false }));
    await run("invoice.review_waiting", [coord.row.id]);
    expect(await inbox(coord.row.id, "invoice.review_waiting")).toBe(1);
    expect(await queued(coord.row.id)).toEqual({ email: 0, push: 0 });
    // Their Alerts page shows the choice under its category.
    const settings = await get().db.transaction((tx) => alertSettings(coord.actor, tx));
    expect(settings.types.find((t) => t.type === "invoice.review_waiting")).toEqual({ type: "invoice.review_waiting", label: "Invoice waiting for review", category: "Billing and invoices" });
    expect(settings.prefs["invoice.review_waiting"]).toEqual({ email: false, push: false });
  });

  test("an assistant turns off push for a date of hire to approve and still gets the email", async () => {
    const asst = await person("assistant_coordinator");
    await get().db.transaction((tx) => setPreference(asst.actor, tx, "hire_date_request.new", { email: true, push: false }));
    await run("hire_date_request.new", [asst.row.id]);
    expect(await queued(asst.row.id)).toEqual({ email: 1, push: 0 });
  });

  test("setPreference refuses an alert not on the person's list", async () => {
    const asst = await person("assistant_coordinator");
    await expect(get().db.transaction((tx) => setPreference(asst.actor, tx, "access_review.reminder", { email: false, push: false }))).rejects.toThrow("This alert is not on your list.");
    const deputy = await person("personnel");
    await expect(get().db.transaction((tx) => setPreference(deputy.actor, tx, "invoice.review_waiting", { email: false, push: false }))).rejects.toThrow("This alert is not on your list.");
    await expect(get().db.transaction((tx) => setPreference(asst.actor, tx, "server.disk_low", { email: false, push: false }))).rejects.toThrow("This alert is not on your list.");
    expect(await prefsOf(asst.row.id)).toHaveLength(0);
    expect(await prefsOf(deputy.row.id)).toHaveLength(0);
  });

  test("W-9 alerts are not on the list while the agency does not use W-9s", async () => {
    const coord = await person("coordinator");
    await get().db.transaction((tx) => setPreference(coord.actor, tx, "w9.approved", { email: false, push: true }));
    await setW9s(false);
    await expect(get().db.transaction((tx) => setPreference(coord.actor, tx, "w9.approved", { email: true, push: true }))).rejects.toThrow("This alert is not on your list.");
    // Select all skips them; the choice saved while W-9s were on stays.
    await get().db.transaction((tx) => setAllPreferences(coord.actor, tx, true));
    const rows = await prefsOf(coord.row.id);
    expect(rows.find((r) => r.type === "w9.approved")).toMatchObject({ email: false, push: true });
    expect(rows.filter((r) => r.type !== "w9.approved").map((r) => r.type).sort(byText)).toEqual(personalAlertTypes(coord.actor, { w9s: false }).map((t) => t.type).sort(byText));
    const settings = await get().db.transaction((tx) => alertSettings(coord.actor, tx));
    expect(settings.types.some((t) => t.type.startsWith("w9."))).toBe(false);
  });

  test("the agency switch stays the ceiling over a personal choice", async () => {
    const asst = await person("assistant_coordinator");
    const coord = await person("coordinator");
    await get().db.transaction((tx) => saveAgencyNotifications(admin, tx, { "invoice.review_waiting": { assistant: { email: false } } }));
    for (const p of [asst, coord]) await get().db.transaction((tx) => setPreference(p.actor, tx, "invoice.review_waiting", { email: true, push: true }));
    await run("invoice.review_waiting", [asst.row.id, coord.row.id]);
    expect(await queued(asst.row.id)).toEqual({ email: 0, push: 1 });
    expect(await queued(coord.row.id)).toEqual({ email: 1, push: 1 });
    expect(await inbox(asst.row.id, "invoice.review_waiting")).toBe(1);
    // The assistant's Alerts page shows the email box off, turned off by the agency.
    const settings = await get().db.transaction((tx) => alertSettings(asst.actor, tx));
    expect(settings.agencyOff["invoice.review_waiting"]).toEqual({ email: true, push: false });
  });

  test("an alert that can be about their own work is not greyed while the deputy switch still sends it", async () => {
    const coord = await person("coordinator");
    const types = ["invoice.email_failed", "message.ack_reminder", "ops_plan.agreed"] as const;
    await get().db.transaction((tx) => saveAgencyNotifications(admin, tx, Object.fromEntries(types.map((t) => [t, { coordinator: { email: false } }]))));
    const offWithDeputyOn = (await get().db.transaction((tx) => alertSettings(coord.actor, tx))).agencyOff;
    for (const t of types) expect(offWithDeputyOn[t]).toBeUndefined();
    // With the deputy switch off too, nothing sends it, so the box is greyed.
    await get().db.transaction((tx) => saveAgencyNotifications(admin, tx, Object.fromEntries(types.map((t) => [t, { personnel: { email: false } }]))));
    const offBoth = (await get().db.transaction((tx) => alertSettings(coord.actor, tx))).agencyOff;
    for (const t of types) expect(offBoth[t]).toEqual({ email: true, push: false });
  });

  test("a choice hidden by a role change no longer applies, and applies again when the role lists it again", async () => {
    const coord = await person("coordinator");
    await get().db.transaction((tx) => setAllPreferences(coord.actor, tx, false));
    const setRole = (role: Role) => get().db.update(users).set({ role }).where(eq(users.id, coord.row.id));
    const ownWork = (type: NotificationType) => get().db.transaction((tx) => emit(tx, { type, recipients: [coord.row.id], ownWork: [coord.row.id], title: "T", body: "B", link: "/x" }));
    await setRole("personnel");
    const deputy: Actor = { ...coord.actor, role: "personnel" };
    const list = (await get().db.transaction((tx) => alertSettings(deputy, tx))).types.map((t) => t.type);
    expect(list).not.toContain("invoice.email_failed");
    expect(list).not.toContain("ops_plan.agreed");
    // Not on the deputy list, so the stored off choice cannot be changed there: the defaults apply.
    await ownWork("invoice.email_failed");
    await ownWork("ops_plan.agreed");
    expect(await queued(coord.row.id)).toEqual({ email: 2, push: 2 });
    // A choice still on the list keeps applying.
    await run("job.changed", [coord.row.id]);
    expect(await queued(coord.row.id)).toEqual({ email: 2, push: 2 });
    // Made a coordinator again, the stored choice is on the list and applies again.
    await setRole("coordinator");
    await ownWork("invoice.email_failed");
    expect(await queued(coord.row.id)).toEqual({ email: 2, push: 2 });
  });

  test("staff cannot switch off the assignment alerts, which always go out", async () => {
    const coord = await person("coordinator");
    for (const t of ["assignment.assigned", "assignment.removed"]) {
      await expect(get().db.transaction((tx) => setPreference(coord.actor, tx, t, { email: false, push: false }))).rejects.toThrow("This alert is not on your list.");
    }
    const deputy = await person("personnel");
    await get().db.transaction((tx) => setPreference(deputy.actor, tx, "assignment.assigned", { email: false, push: true }));
    expect(await prefsOf(deputy.row.id)).toHaveLength(1);
  });

  test("saved personal choices from before the update stay", async () => {
    const coord = await person("coordinator");
    const asst = await person("assistant_coordinator");
    // Rows as 0.18.0 stored them: a coordinator's choices for an alert on their list then, and on it now.
    await get().db.insert(notificationPrefs).values([
      { userId: coord.row.id, type: "job.changed", email: false, push: true },
      { userId: coord.row.id, type: "vendor.request_submitted", email: true, push: false },
    ]);
    const settings = await get().db.transaction((tx) => alertSettings(coord.actor, tx));
    expect(settings.prefs["job.changed"]).toEqual({ email: false, push: true });
    expect(settings.prefs["vendor.request_submitted"]).toEqual({ email: true, push: false });
    expect(settings.types.map((t) => t.type)).toEqual(expect.arrayContaining(["job.changed", "vendor.request_submitted"]));
    await run("job.changed", [coord.row.id]);
    expect(await queued(coord.row.id)).toEqual({ email: 0, push: 1 });

    // A row for an alert no longer on someone's list (a coordinator who is now an assistant) reads and sends without error.
    await get().db.insert(notificationPrefs).values({ userId: asst.row.id, type: "access_review.reminder", email: false, push: false });
    const own = await get().db.transaction((tx) => alertSettings(asst.actor, tx));
    expect(own.types.map((t) => t.type)).not.toContain("access_review.reminder");
    await run("invoice.review_waiting", [asst.row.id]);
    expect(await queued(asst.row.id)).toEqual({ email: 1, push: 1 });
    await run("access_review.reminder", [asst.row.id]);
    expect(await inbox(asst.row.id, "access_review.reminder")).toBe(1);
    await get().db.transaction((tx) => setAllPreferences(asst.actor, tx, false));
    expect((await prefsOf(asst.row.id)).find((r) => r.type === "access_review.reminder")).toMatchObject({ email: false, push: false });
  });
});
