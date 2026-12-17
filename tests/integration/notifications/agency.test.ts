import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

const push = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ ...push, default: push }));

import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoices, notificationPrefs, notifications, pushSubscriptions, undeliveredAlerts, vendors, vendorUsers } from "@/db/schema";
import { cancelJob } from "@/domain/jobs/jobs";
import { vendorCancelJob } from "@/domain/vendor-portal/requests";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { agencyNotificationSettings, agencyTurnedOff, saveAgencyNotifications } from "@/domain/notifications/agency";
import type { AgencyChannels } from "@/domain/notifications/catalog";
import { decodeNotifyJob, emit, retryUndeliveredAlerts, type NotifyJob } from "@/domain/notifications/notify";
import { defaultChannels, NOTIFICATION_TYPES } from "@/domain/notifications/types";
import { alertSettings } from "@/domain/personnel/views";
import { setPreference } from "@/domain/notifications/prefs";
import { suspendUser } from "@/domain/users/suspension";
import { vendorEmail } from "@/domain/payment-issues/issues";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { EMAIL_QUEUE, NOTIFY_EMAIL_QUEUE, NOTIFY_PUSH_QUEUE } from "@/jobs/boss";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { setupFixture } from "../assignments/helpers";

describe("agency notification settings", () => {
  const get = useTestDb();
  const { drainNotifications, drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let n = 0;
  let admin: Actor;
  let coord: Actor;
  let fx: Awaited<ReturnType<typeof setupFixture>>;

  const person = async (role: "personnel" | "coordinator" | "admin" | "vendor" = "personnel") => {
    const u = await makeUser(get().db, role, `ag${++n}@example.test`);
    await get().db.insert(pushSubscriptions).values({ userId: u.row.id, endpoint: `https://fcm.googleapis.com/fcm/send/${u.row.id}`, keys: { p256dh: "k", auth: "a" } });
    return u;
  };
  const run = (e: Parameters<typeof emit>[1]) => get().db.transaction((tx) => emit(tx, e));
  const ev = (type: (typeof NOTIFICATION_TYPES)[number], recipients: string[], extra: Partial<Parameters<typeof emit>[1]> = {}) => ({ type, recipients, title: "T", body: "B", link: "/x", ...extra });
  const save = (actor: Actor, channels: Parameters<typeof saveAgencyNotifications>[2]) => get().db.transaction((tx) => saveAgencyNotifications(actor, tx, channels));
  const inbox = async (userId: string) => (await get().db.select().from(notifications).where(eq(notifications.userId, userId))).length;
  /** Queued notify jobs per user: how many email and push jobs each has. */
  const queued = async () => {
    const rows = (await get().db.execute(sql`select name, data from pgboss.job where name in (${NOTIFY_EMAIL_QUEUE}, ${NOTIFY_PUSH_QUEUE})`)).rows as Array<{ name: string; data: NotifyJob }>;
    const out = new Map<string, { email: number; push: number }>();
    for (const r of rows) {
      const c = decodeNotifyJob(r.data);
      const cur = out.get(c.userId) ?? { email: 0, push: 0 };
      if (r.name === NOTIFY_EMAIL_QUEUE) cur.email++;
      else cur.push++;
      out.set(c.userId, cur);
    }
    return out;
  };
  const clearQueue = () => get().db.execute(sql`delete from pgboss.job where name in (${NOTIFY_EMAIL_QUEUE}, ${NOTIFY_PUSH_QUEUE}, ${EMAIL_QUEUE})`);

  beforeAll(async () => {
    const { db } = get();
    fx = await setupFixture(db, "ag");
    admin = (await makeUser(db, "admin", "ag-admin@example.test")).actor;
    coord = fx.coord;
  });

  beforeEach(async () => {
    mail.clear();
    setEmailSender(mail);
    // Every test starts from the defaults: nothing stored, so every switch is on.
    await get().db.execute(sql`update settings set value = value - 'notificationChannels'`);
    await drain();
    await clearQueue();
  });

  test("an agency switch that is off blocks that channel for that group only, and the inbox still records it", async () => {
    const deputy = await person("personnel");
    const staff = await person("coordinator");
    await save(coord, { "invoice.email_failed": { coordinator: { email: false }, personnel: { push: false } } });
    await run(ev("invoice.email_failed", [deputy.row.id, staff.row.id]));
    const q = await queued();
    expect(q.get(deputy.row.id)).toEqual({ email: 1, push: 0 });
    expect(q.get(staff.row.id)).toEqual({ email: 0, push: 1 });
    expect(await inbox(deputy.row.id)).toBe(1);
    expect(await inbox(staff.row.id)).toBe(1);
  });

  test("each staff role follows its own group's switch", async () => {
    const assistant = (await makeUser(get().db, "assistant_coordinator", `ag${++n}@example.test`)).row;
    const staff = await person("coordinator");
    const boss = await person("admin");
    await get().db.insert(pushSubscriptions).values({ userId: assistant.id, endpoint: `https://fcm.googleapis.com/fcm/send/${assistant.id}`, keys: { p256dh: "k", auth: "a" } });
    await save(coord, { "invoice.review_waiting": { assistant: { email: false }, admin: { push: false } } });
    await run(ev("invoice.review_waiting", [assistant.id, staff.row.id, boss.row.id]));
    const q = await queued();
    expect(q.get(assistant.id)).toEqual({ email: 0, push: 1 });
    expect(q.get(staff.row.id)).toEqual({ email: 1, push: 1 });
    expect(q.get(boss.row.id)).toEqual({ email: 1, push: 0 });
  });

  // Review Focus 4: a page or script opened before the update may still send the old staff group.
  test("a PATCH with the old staff group turns the switch off for every staff group the type lists", async () => {
    const saved = await save(coord, { "access_review.reminder": { staff: { email: false } } } as AgencyChannels);
    expect(saved["access_review.reminder"]).toEqual({ coordinator: { email: false }, admin: { email: false } });
    const both = await save(coord, { "invoice.email_failed": { staff: { push: false }, personnel: { email: false } } } as AgencyChannels);
    expect(both["invoice.email_failed"]).toEqual({ personnel: { email: false }, assistant: { push: false }, coordinator: { push: false }, admin: { push: false } });
    // Only the switches sent change: a staff group already off stays off when the old group turns another channel off.
    await save(coord, { "invoice.batch_due": { coordinator: { email: false } } });
    expect((await save(coord, { "invoice.batch_due": { staff: { push: false } } } as AgencyChannels))["invoice.batch_due"]).toEqual({
      assistant: { push: false },
      coordinator: { email: false, push: false },
      admin: { push: false },
    });
  });

  // Review Focus 4: until migration 0069 moves them, stored 0.18.0 settings still hold staff switches.
  test("stored settings from 0.18.0 with staff switches read as the staff groups, and the next save stores them that way", async () => {
    const { db } = get();
    await save(coord, { "job.changed": { personnel: { push: false } } });
    const legacy = {
      "job.changed": { personnel: { push: false } },
      "invoice.review_waiting": { staff: { email: false } },
      "access_review.reminder": { staff: { push: false } },
      "server.backup_overdue": { staff: { email: true } },
      "ops_plan.overdue": { staff: { push: false }, personnel: { email: false } },
    };
    await db.execute(sql`update settings set value = jsonb_set(value, '{notificationChannels}', ${JSON.stringify(legacy)}::jsonb)`);
    const expanded = {
      "job.changed": { personnel: { push: false } },
      "invoice.review_waiting": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } },
      "access_review.reminder": { coordinator: { push: false }, admin: { push: false } },
      "server.backup_overdue": { admin: { email: true } },
      "ops_plan.overdue": { personnel: { email: false }, assistant: { push: false }, coordinator: { push: false }, admin: { push: false } },
    };
    expect((await db.transaction((tx) => getSettings(tx))).notificationChannels).toEqual(expanded);
    expect((await db.transaction((tx) => agencyNotificationSettings(coord, tx))).channels).toEqual(expanded);
    expect((await db.transaction((tx) => agencyTurnedOff(tx, "assistant_coordinator")))["invoice.review_waiting"]).toEqual({ email: true, push: false });
    // The stored staff switch still governs sending before anything is saved.
    const boss = await person("admin");
    await run(ev("invoice.review_waiting", [boss.row.id]));
    expect((await queued()).get(boss.row.id)).toEqual({ email: 0, push: 1 });

    await save(coord, { "job.canceled": { personnel: { push: false } } });
    const [row] = (await db.execute(sql`select value->'notificationChannels' as c from settings limit 1`)).rows as Array<{ c: Record<string, unknown> }>;
    expect(row.c).toEqual({ ...expanded, "job.canceled": { personnel: { push: false } } });
  });

  test("vendor email off for Detail reactivated: the vendor gets the inbox entry and no email; deputies still get theirs", async () => {
    const vendor = await person("vendor");
    const deputy = await person("personnel");
    await save(admin, { "job.reactivated": { vendor: { email: false } } });
    await run(ev("job.reactivated", [vendor.row.id, deputy.row.id]));
    const q = await queued();
    expect(q.get(vendor.row.id)).toBeUndefined();
    expect(q.get(deputy.row.id)).toEqual({ email: 1, push: 1 });
    expect(await inbox(vendor.row.id)).toBe(1);
    await drainNotifications();
    expect(mail.sent.map((m) => m.to)).toEqual([[deputy.row.email]]);
  });

  test("a coordinator on a detail counts as personnel for detail alerts", async () => {
    const staff = await person("coordinator");
    await save(admin, { "job.changed": { personnel: { email: false } } });
    await run(ev("job.changed", [staff.row.id]));
    expect((await queued()).get(staff.row.id)).toEqual({ email: 0, push: 1 });
  });

  test("a shared alert about a coordinator's own work goes out if either the deputy or the Coordinators switch is on (owner 2026-12-02)", async () => {
    const own = await person("coordinator");
    const other = await person("coordinator");
    // Staff email off, deputy email on; staff push off, deputy push off.
    await save(coord, { "ops_plan.due_soon": { coordinator: { email: false, push: false }, personnel: { push: false } } });
    await run(ev("ops_plan.due_soon", [own.row.id, other.row.id], { ownWork: [own.row.id] }));
    const q = await queued();
    // Their own ops plan: the deputy email switch is on, so it is emailed; push is off on both.
    expect(q.get(own.row.id)).toEqual({ email: 1, push: 0 });
    // Another coordinator overseeing it: the Coordinators switches decide.
    expect(q.get(other.row.id)).toBeUndefined();
  });

  test("a coordinator's Profile calls an own-work shared alert turned off only when both switches are off", async () => {
    await save(coord, { "message.received": { coordinator: { email: false }, personnel: { email: true } } });
    expect((await get().db.transaction((tx) => agencyTurnedOff(tx, "coordinator")))["message.received"]?.email ?? false).toBe(false);
    await save(coord, { "message.received": { coordinator: { email: false }, personnel: { email: false } } });
    expect((await get().db.transaction((tx) => agencyTurnedOff(tx, "coordinator")))["message.received"]?.email).toBe(true);
    await save(coord, { "message.received": { coordinator: { email: true }, personnel: { email: true } } });
  });

  test("an email that cannot be queued is kept and sent later: the action commits, the same person's push and others' alerts go now", async () => {
    const first = await person("personnel");
    const second = await person("personnel");
    await clearQueue();
    await get().db.delete(undeliveredAlerts);
    // The first job insert fails; the sequence is not rolled back with the savepoint, so only that one does.
    await get().db.execute(sql`create sequence if not exists test_fail_once`);
    await get().db.execute(sql`select setval('test_fail_once', 1, false)`);
    await get().db.execute(sql`create or replace function test_refuse_job() returns trigger language plpgsql as $$ begin if nextval('test_fail_once') = 1 then raise exception 'queue down'; end if; return new; end $$`);
    await get().db.execute(sql`create trigger test_refuse_job before insert on pgboss.job for each row execute function test_refuse_job()`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const result = await run(ev("job.changed", [first.row.id, second.row.id]));
      // Nothing is lost: the dropped job waits to be sent again.
      expect(result.failed).toBe(0);
      expect(await inbox(first.row.id)).toBe(1);
      expect(await inbox(second.row.id)).toBe(1);
      const total = () => queued().then((q) => [...q.values()].reduce((n, c) => n + c.email + c.push, 0));
      expect(await total()).toBe(3);
      const [kept] = await get().db.select().from(undeliveredAlerts);
      expect(kept.queue).toBe(NOTIFY_EMAIL_QUEUE);
      // It keeps the email as rendered, not a fallback in another alert's words.
      expect(decodeNotifyJob(kept.data).rendered?.subject).toBeTruthy();
    } finally {
      quiet.mockRestore();
      await get().db.execute(sql`drop trigger if exists test_refuse_job on pgboss.job`);
      await get().db.execute(sql`drop function if exists test_refuse_job()`);
      await get().db.execute(sql`drop sequence if exists test_fail_once`);
    }
    // The retry job queues it once the queue works again.
    expect(await get().db.transaction((tx) => retryUndeliveredAlerts(tx, new Date()))).toBe(1);
    expect(await get().db.select().from(undeliveredAlerts)).toHaveLength(0);
    const q = await queued();
    expect([...q.values()].reduce((n, c) => n + c.email + c.push, 0)).toBe(4);
  });

  test("a retry that fails again waits longer, and gives up after a day", async () => {
    await get().db.delete(undeliveredAlerts);
    const p = await person("personnel");
    const now = new Date();
    const [row] = await get().db.insert(undeliveredAlerts).values({ userId: p.row.id, queue: NOTIFY_PUSH_QUEUE, data: { enc: "not-a-real-job" }, nextAttemptAt: now }).returning();
    await get().db.execute(sql`create or replace function test_refuse_job() returns trigger language plpgsql as $$ begin raise exception 'queue down'; end $$`);
    await get().db.execute(sql`create trigger test_refuse_job before insert on pgboss.job for each row execute function test_refuse_job()`);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await get().db.transaction((tx) => retryUndeliveredAlerts(tx, now))).toBe(0);
      const [after] = await get().db.select().from(undeliveredAlerts).where(eq(undeliveredAlerts.id, row.id));
      expect(after.attempts).toBe(1);
      expect(after.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
      // Past a day of tries it is dropped, and logged.
      await get().db.update(undeliveredAlerts).set({ createdAt: new Date(now.getTime() - 25 * 3_600_000), nextAttemptAt: now }).where(eq(undeliveredAlerts.id, row.id));
      await get().db.transaction((tx) => retryUndeliveredAlerts(tx, now));
      expect(await get().db.select().from(undeliveredAlerts)).toHaveLength(0);
    } finally {
      quiet.mockRestore();
      await get().db.execute(sql`drop trigger if exists test_refuse_job on pgboss.job`);
      await get().db.execute(sql`drop function if exists test_refuse_job()`);
    }
  });

  test("personal preferences still apply when the agency switch is on", async () => {
    const deputy = await person("personnel");
    await get().db.insert(notificationPrefs).values({ userId: deputy.row.id, type: "job.changed", email: false, push: true });
    await run(ev("job.changed", [deputy.row.id]));
    expect((await queued()).get(deputy.row.id)).toEqual({ email: 0, push: 1 });
  });

  test("direct messages from coordinators always arrive; other messages follow the agency switch", async () => {
    const deputy = await person("personnel");
    await save(admin, { "message.received": { personnel: { email: false, push: false } } });
    await run(ev("message.received", [deputy.row.id]));
    expect((await queued()).get(deputy.row.id)).toBeUndefined();
    await run(ev("message.received", [deputy.row.id], { mandatory: true }));
    expect((await queued()).get(deputy.row.id)).toEqual({ email: 1, push: 1 });
    expect(await inbox(deputy.row.id)).toBe(2);
  });

  test("other coordinator-sent alerts skip personal choices but follow the agency switch", async () => {
    const deputy = await person("personnel");
    await get().db.insert(notificationPrefs).values({ userId: deputy.row.id, type: "assignment.assigned", email: false, push: false });
    await save(admin, { "assignment.assigned": { personnel: { push: false } } });
    await run(ev("assignment.assigned", [deputy.row.id], { mandatory: true }));
    expect((await queued()).get(deputy.row.id)).toEqual({ email: 1, push: 0 });
  });

  test("with default settings the same notifications go out as before, for every type and group", async () => {
    const vendor = await person("vendor");
    const deputy = await person("personnel");
    const staff = await person("coordinator");
    for (const type of NOTIFICATION_TYPES) {
      await clearQueue();
      await run(ev(type, [vendor.row.id, deputy.row.id, staff.row.id]));
      const q = await queued();
      // Today's rule: email per the role's default choice; push per the default, never to vendors.
      const want = (role: "vendor" | "personnel" | "coordinator") => {
        const d = defaultChannels(type, role);
        const r = { email: d.email ? 1 : 0, push: role !== "vendor" && d.push ? 1 : 0 };
        return r.email || r.push ? r : undefined;
      };
      expect(q.get(vendor.row.id), `${type} vendor`).toEqual(want("vendor"));
      expect(q.get(deputy.row.id), `${type} personnel`).toEqual(want("personnel"));
      expect(q.get(staff.row.id), `${type} staff`).toEqual(want("coordinator"));
    }
  });

  test("staff canceling a detail tell the vendor's logins (the one deliberate addition to today's alerts); the vendor canceling it does not", async () => {
    const { db } = get();
    const login = await person("vendor");
    await db.insert(vendorUsers).values({ userId: login.row.id, vendorId: fx.vendorId });
    const vendorActor = { ...login.actor, vendorId: fx.vendorId };
    const vendorInbox = () => db.select().from(notifications).where(and(eq(notifications.userId, login.row.id), eq(notifications.type, "job.canceled")));

    const { job } = await fx.mkJob();
    await db.transaction((tx) => cancelJob(coord, tx, job.id, "Lot closed after a suspension"));
    const [row] = await vendorInbox();
    expect(row.title).toBe("Detail canceled");
    expect(row.body).toBe(`Detail #${job.number} on ${new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", dateStyle: "medium" }).format(job.startAt)} was canceled.`);
    expect(row.body).not.toMatch(/Lot closed|suspen/i);
    // On by default: the vendor login's email is queued.
    expect((await queued()).get(login.row.id)).toEqual({ email: 1, push: 0 });

    // Vendor email off: the inbox row is still written, no email.
    await clearQueue();
    await save(admin, { "job.canceled": { vendor: { email: false } } });
    const second = await fx.mkJob();
    await db.transaction((tx) => cancelJob(admin, tx, second.job.id, "Rain"));
    expect(await vendorInbox()).toHaveLength(2);
    expect((await queued()).get(login.row.id)).toBeUndefined();

    // The vendor canceling its own detail is not told about it.
    const third = await fx.mkJob();
    await db.transaction((tx) => vendorCancelJob(vendorActor, tx, third.job.id, "No longer needed", new Date("2035-01-01T12:00:00Z")));
    expect(await vendorInbox()).toHaveLength(2);
  });

  test("locked types cannot be turned off, by the service or by a settings patch", async () => {
    await expect(save(admin, { "auth.sign_in_code": { personnel: { email: false } } })).rejects.toThrow(ValidationError);
    await expect(save(coord, { "invoice.delivery": { vendor: { email: false } } })).rejects.toThrow(/This email is the invoice/);
    await expect(get().db.transaction((tx) => updateSettings(admin, tx, { notificationChannels: { "auth.invite": { vendor: { email: false } } } }))).rejects.toThrow(ValidationError);
    expect((await get().db.transaction((tx) => getSettings(tx))).notificationChannels).toEqual({});
  });

  test("every change is audited with before and after", async () => {
    const { db } = get();
    const since = new Date();
    await save(coord, { "job.canceled": { personnel: { push: false } } });
    const [row] = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "settings.notifications"), eq(auditLog.actorUserId, coord.userId), sql`${auditLog.at} >= ${since}`));
    expect(row.before).toEqual({ notificationChannels: {} });
    expect(row.after).toEqual({ notificationChannels: { "job.canceled": { personnel: { push: false } } } });
  });

  test("admins and coordinators can read and edit; personnel and vendors are forbidden", async () => {
    const deputy = (await person("personnel")).actor;
    const vendorLogin = (await person("vendor")).actor;
    for (const a of [deputy, vendorLogin]) {
      await expect(save(a, { "job.changed": { personnel: { email: false } } })).rejects.toThrow(ForbiddenError);
      await expect(get().db.transaction((tx) => agencyNotificationSettings(a, tx))).rejects.toThrow(ForbiddenError);
    }
    await save(coord, { "job.changed": { personnel: { email: false } } });
    const view = await get().db.transaction((tx) => agencyNotificationSettings(admin, tx));
    expect(view.channels["job.changed"]?.personnel?.email).toBe(false);
  });

  test("W-9 switches are hidden while W-9s are off and come back as they were, even after a save while off", async () => {
    const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    const view = async () => (await get().db.transaction((tx) => agencyNotificationSettings(coord, tx))).channels;
    const w9Keys = (c: object) => Object.keys(c).filter((k) => k.startsWith("w9."));
    const w9Choices = { "w9.approved": { personnel: { email: false } }, "w9.renewal_reminder": { personnel: { push: false } } };
    await save(coord, w9Choices);
    try {
      await setW9s(false);
      expect(w9Keys(await view())).toEqual([]);
      const saved = await save(coord, { "job.changed": { personnel: { email: false } } });
      expect(w9Keys(saved)).toEqual([]);
      // Hidden, not deleted.
      expect((await get().db.transaction((tx) => getSettings(tx))).notificationChannels).toMatchObject(w9Choices);
      await setW9s(true);
      expect(await view()).toEqual({ ...w9Choices, "job.changed": { personnel: { email: false } } });
    } finally {
      await setW9s(true);
    }
  });

  test("while W-9s are off a save that sets a W-9 switch is refused and nothing is saved; other saves go through", async () => {
    const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    const stored = async () => (await get().db.transaction((tx) => getSettings(tx))).notificationChannels;
    try {
      await setW9s(false);
      const before = await stored();
      await expect(save(coord, { "w9.rejected": { personnel: { push: false } } })).rejects.toThrow(new ValidationError("This agency does not use W-9s."));
      await expect(save(coord, { "w9.approved": { personnel: { email: true } }, "job.canceled": { personnel: { email: false } } })).rejects.toThrow(ValidationError);
      expect(await stored()).toEqual(before);
      const saved = await save(coord, { "job.reactivated": { personnel: { push: false } } });
      expect(saved["job.reactivated"]).toEqual({ personnel: { push: false } });
      await setW9s(true);
      expect((await save(coord, { "w9.rejected": { personnel: { push: false } } }))["w9.rejected"]).toEqual({ personnel: { push: false } });
    } finally {
      await setW9s(true);
    }
  });

  test("a W-9 save that waits on a save turning W-9s off is refused once that commits", async () => {
    const { db } = get();
    const setW9s = (on: boolean) => db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    const stored = async () => (await db.transaction((tx) => getSettings(tx))).notificationChannels;
    try {
      await setW9s(true); // the settings row exists, so both saves lock the same row
      const before = await stored();
      let outcome: Promise<unknown> | undefined;
      await db.transaction(async (tx) => {
        await updateSettings(admin, tx, { w9Enabled: false });
        // Starts while W-9s are still on for everyone else, then waits on the settings row until the change commits.
        outcome = db.transaction((t2) => saveAgencyNotifications(coord, t2, { "w9.rejected": { personnel: { email: false } } })).then(() => "saved", (err: unknown) => err);
        await waitForLockWaits(db);
      });
      expect(await outcome).toEqual(new ValidationError("This agency does not use W-9s."));
      expect(await stored()).toEqual(before);
    } finally {
      await setW9s(true);
    }
  });

  test("a person's own Alerts list has no W-9 alerts, whether W-9s are on or off", async () => {
    const deputy = await person("personnel");
    const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    const w9Types = async () => (await get().db.transaction((tx) => alertSettings(deputy.actor, tx))).types.filter((t) => t.type.startsWith("w9."));
    expect(await w9Types()).toEqual([]);
    try {
      await setW9s(false);
      expect(await w9Types()).toEqual([]);
    } finally {
      await setW9s(true);
    }
  });

  test("the personal alert settings say which channels the agency turned off", async () => {
    const deputy = await person("personnel");
    await save(admin, { "job.changed": { personnel: { email: false } }, "billing.ready": { personnel: { push: false } } });
    const s = await get().db.transaction((tx) => alertSettings(deputy.actor, tx));
    expect(s.agencyOff["job.changed"]).toEqual({ email: true, push: false });
    expect(s.agencyOff["billing.ready"]).toEqual({ email: false, push: true });
    expect(s.agencyOff["job.canceled"]).toBeUndefined();
    const off = await get().db.transaction((tx) => agencyTurnedOff(tx, "coordinator"));
    expect(off["job.changed"]).toEqual({ email: true, push: false });
  });

  test("the personal alert settings carry the defaults for the person's role, as emit uses them", async () => {
    const deputy = await person("personnel");
    const boss = await person("admin");
    const mine = await get().db.transaction((tx) => alertSettings(deputy.actor, tx));
    const admins = await get().db.transaction((tx) => alertSettings(boss.actor, tx));
    expect(mine.defaults["message.received"]).toEqual({ email: true, push: true });
    expect(admins.defaults["message.received"]).toEqual({ email: false, push: true });
    for (const type of NOTIFICATION_TYPES) expect(admins.defaults[type], type).toEqual(defaultChannels(type, "admin"));
  });

  test("a vendor manager's own Alerts list has the vendor request alerts, under the Coordinators switches, and their choice applies", async () => {
    const m = await person("personnel");
    const manager: Actor = { ...m.actor, managedVendorIds: [fx.vendorId] };
    await save(admin, { "vendor.request_edited": { coordinator: { push: false } } });
    const s = await get().db.transaction((tx) => alertSettings(manager, tx));
    expect(s.types.map((t) => t.type)).toEqual(expect.arrayContaining(["vendor.request_submitted", "vendor.request_edited"]));
    expect(s.agencyOff["vendor.request_edited"]).toEqual({ email: false, push: true });
    const plain = await get().db.transaction((tx) => alertSettings(m.actor, tx));
    expect(plain.types.map((t) => t.type)).not.toContain("vendor.request_submitted");

    await get().db.transaction((tx) => setPreference(manager, tx, "vendor.request_submitted", { email: false, push: true }));
    await run(ev("vendor.request_submitted", [m.row.id]));
    await run(ev("vendor.request_edited", [m.row.id]));
    expect((await queued()).get(m.row.id)).toEqual({ email: 1, push: 1 });
  });

  test("the vendor payment-issue email follows the agency switch", async () => {
    const { db } = get();
    await db.update(vendors).set({ billingEmails: ["ap@ag-vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    const p = await fx.person();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const [inv] = await db.insert(invoices).values({ assignmentId: a.id, vendorId: fx.vendorId, payeeUserId: p.userId, minutes: 240, rateCents: 7000, totalCents: 28000, status: "sent" }).returning();
    await save(admin, { "payment_issue.waiting_on": { vendor: { email: false } } });
    expect(await db.transaction((tx) => vendorEmail(tx, inv, "payment_issue.waiting_on"))).toBe("off");
    await save(admin, { "payment_issue.waiting_on": { vendor: { email: true } }, "invoice.vendor_payment_reminder": { vendor: { email: false } } });
    expect(await db.transaction((tx) => vendorEmail(tx, inv, "invoice.vendor_payment_reminder"))).toBe("off");
    expect(await db.transaction((tx) => vendorEmail(tx, inv, "payment_issue.waiting_on"))).toBe("sent");
    await drain();
    expect(mail.sent.map((m) => m.subject)).toEqual(["Payment issue: invoice ED-000001"]);
  });

  test("a suspension notice goes to the deputy's inbox only: never email or push, whatever the agency or the deputy chose", async () => {
    const deputy = await person("personnel");
    // The deputy asked for email and push; the agency cannot turn either on for this type.
    await get().db.insert(notificationPrefs).values({ userId: deputy.row.id, type: "user.suspended", email: true, push: true });
    await expect(save(coord, { "user.suspended": { personnel: { email: true } } })).rejects.toBeInstanceOf(ValidationError);
    await expect(save(coord, { "user.suspended": { personnel: { push: true } } })).rejects.toBeInstanceOf(ValidationError);
    await get().db.transaction((tx) => suspendUser(coord, tx, deputy.row.id, { reason: "Policy review", until: null, removeFutureAssignments: false }));
    const rows = await get().db.select().from(notifications).where(and(eq(notifications.userId, deputy.row.id), eq(notifications.type, "user.suspended")));
    expect(rows).toHaveLength(1);
    expect((await queued()).get(deputy.row.id)).toBeUndefined();
    await drainNotifications();
    expect(mail.sent.filter((m) => m.to.includes(deputy.row.email))).toHaveLength(0);
    expect(push.sendNotification).not.toHaveBeenCalledWith(expect.objectContaining({ endpoint: `https://fcm.googleapis.com/fcm/send/${deputy.row.id}` }), expect.anything(), expect.anything());
    // The deputy's own alert page offers nothing to switch for it, and the agency page shows it as off.
    expect((await get().db.transaction((tx) => agencyTurnedOff(tx, "personnel")))["user.suspended"]).toBeUndefined();
  });
});
