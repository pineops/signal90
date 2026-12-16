import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";

const push = vi.hoisted(() => ({ setVapidDetails: vi.fn(), sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ ...push, default: push }));

import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { auditLog, notificationPrefs, notifications, pushSubscriptions, quietHours, users } from "@/db/schema";
import { ValidationError } from "@/domain/errors";
import { emit } from "@/domain/notifications/notify";
import { markRead, setAllPreferences, setPreference, setQuietHours, subscribePush } from "@/domain/notifications/prefs";
import { personalAlertTypes } from "@/domain/notifications/personal";
import { saveAgencyNotifications } from "@/domain/notifications/agency";
import { NOTIFY_EMAIL_QUEUE, NOTIFY_PUSH_QUEUE } from "@/jobs/boss";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { agencyInstant } from "@/domain/time/agency-time";
import { byText } from "@/lib/sort";

// Fake push sends are async to match web-push; they answer at once.

describe("notification core", () => {
  const get = useTestDb();
  const { drainNotifications: drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let n = 0;
  const person = async (role: "personnel" | "coordinator" | "assistant_coordinator" | "admin" | "vendor" = "personnel", extra: Partial<typeof users.$inferInsert> = {}) =>
    makeUser(get().db, role, `n${++n}@example.test`, extra);
  const ev = (recipients: string[], extra: Record<string, unknown> = {}) => ({
    type: "job.changed" as const,
    recipients,
    title: "Detail changed",
    body: "The start time moved.",
    link: "/jobs/abc",
    ...extra,
  });
  const run = (e: ReturnType<typeof ev>) => get().db.transaction((tx) => emit(tx, e as never));
  const inbox = (userId: string) => get().db.select().from(notifications).where(eq(notifications.userId, userId));
  const jobs = async (queue: string) =>
    (await get().db.execute(sql`select state, start_after as "startAfter" from pgboss.job where name = ${queue}`)).rows as { state: string; startAfter: Date }[];
  const sub = (userId: string, endpoint = `https://fcm.googleapis.com/fcm/send/${userId}`) =>
    get().db.insert(pushSubscriptions).values({ userId, endpoint, keys: { p256dh: "k", auth: "a" } });

  beforeAll(async () => {
    await get().db.execute(sql`select 1`);
  });
  beforeEach(async () => {
    mail.clear();
    setEmailSender(mail);
    push.sendNotification.mockReset();
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    process.env.VAPID_SUBJECT = "mailto:ops@example.test";
    await drain();
    await get().db.execute(sql`delete from pgboss.job where name in (${NOTIFY_EMAIL_QUEUE}, ${NOTIFY_PUSH_QUEUE})`);
  });
  afterEach(() => vi.useRealTimers());

  test("a recipient with email off gets an inbox row and no email", async () => {
    const off = await person();
    const on = await person();
    await get().db.insert(notificationPrefs).values({ userId: off.row.id, type: "job.changed", email: false, push: false });
    await run(ev([off.row.id, on.row.id]));
    expect(await inbox(off.row.id)).toHaveLength(1);
    expect(await inbox(on.row.id)).toHaveLength(1);
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([[on.row.email]]);
    expect(mail.sent[0].subject).toBe("Detail changed");
    expect(mail.sent[0].text).toContain("http://localhost:3000/jobs/abc");
  });

  test("push goes only to users with a subscription and push on", async () => {
    const a = await person();
    const b = await person();
    await sub(a.row.id);
    await sub(b.row.id);
    await get().db.insert(notificationPrefs).values({ userId: b.row.id, type: "job.changed", email: true, push: false });
    await run(ev([a.row.id, b.row.id]));
    await drain();
    expect(push.sendNotification).toHaveBeenCalledTimes(1);
    expect(push.sendNotification.mock.calls[0][0].endpoint).toBe(`https://fcm.googleapis.com/fcm/send/${a.row.id}`);
    // Each send gives up after a timeout instead of waiting on a slow push service.
    expect(push.sendNotification.mock.calls[0][2]).toEqual({ timeout: 10_000 });
  });

  test("a push subscription must name a known push service, and a person keeps at most ten", async () => {
    const { db } = get();
    const a = await person();
    const keys = { p256dh: "k", auth: "a" };
    const subscribe = (endpoint: string) => db.transaction((tx) => subscribePush(a.actor, tx, { endpoint, keys }));
    for (const bad of ["https://push.example.test/x", "https://127.0.0.1/x", "https://10.20.30.40/x", "https://[::1]/x"]) {
      await expect(subscribe(bad)).rejects.toBeInstanceOf(ValidationError);
    }
    const mine = () => db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.row.id));
    expect(await mine()).toHaveLength(0);
    for (let i = 0; i < 11; i++) {
      await subscribe(`https://fcm.googleapis.com/fcm/send/device-${i}`);
      // A distinct last-used time per device, oldest first.
      await db.update(pushSubscriptions).set({ updatedAt: new Date(Date.UTC(2020, 0, 1, 0, i)) }).where(eq(pushSubscriptions.endpoint, `https://fcm.googleapis.com/fcm/send/device-${i}`));
    }
    const left = (await mine()).map((s) => s.endpoint);
    expect(left).toHaveLength(10);
    expect(left).not.toContain("https://fcm.googleapis.com/fcm/send/device-0");
    expect(left).toContain("https://fcm.googleapis.com/fcm/send/device-10");
  });

  const retryNow = () => get().db.execute(sql`update pgboss.job set start_after = now() where name = ${NOTIFY_PUSH_QUEUE} and state = 'retry'`);
  const pushJobStates = async () => (await jobs(NOTIFY_PUSH_QUEUE)).map((j) => j.state);

  test("a 410 or 404 deletes the subscription; a 503 keeps it and retries only that device", async () => {
    const a = await person();
    await sub(a.row.id, "https://fcm.googleapis.com/fcm/send/gone");
    await sub(a.row.id, "https://fcm.googleapis.com/fcm/send/missing");
    await sub(a.row.id, "https://fcm.googleapis.com/fcm/send/flaky");
    await sub(a.row.id, "https://fcm.googleapis.com/fcm/send/fine");
    let flakyUp = false;
    push.sendNotification.mockImplementation((s: { endpoint: string }) => {
      if (s.endpoint.endsWith("gone")) return Promise.reject(Object.assign(new Error("gone"), { statusCode: 410 }));
      if (s.endpoint.endsWith("missing")) return Promise.reject(Object.assign(new Error("missing"), { statusCode: 404 }));
      if (s.endpoint.endsWith("flaky") && !flakyUp) return Promise.reject(Object.assign(new Error("busy"), { statusCode: 503 }));
      return Promise.resolve();
    });
    await run(ev([a.row.id]));
    await drain();
    const left = await get().db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.row.id));
    expect(left.map((s) => s.endpoint).sort(byText)).toEqual(["https://fcm.googleapis.com/fcm/send/fine", "https://fcm.googleapis.com/fcm/send/flaky"]);
    expect(await pushJobStates()).toEqual(["retry"]);
    expect(push.sendNotification).toHaveBeenCalledTimes(4);

    push.sendNotification.mockClear();
    flakyUp = true;
    await retryNow();
    await drain();
    expect(push.sendNotification.mock.calls.map((c) => c[0].endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/flaky"]);
    expect(await pushJobStates()).toEqual(["completed"]);
  });

  test("a stored subscription on a host that is not a push service is deleted and never sent to", async () => {
    const a = await person();
    // Stored before the push host check existed.
    await sub(a.row.id, "https://push.example.test/legacy");
    await sub(a.row.id);
    push.sendNotification.mockResolvedValue(undefined);
    await run(ev([a.row.id]));
    await drain();
    expect(push.sendNotification.mock.calls.map((c) => c[0].endpoint)).toEqual([`https://fcm.googleapis.com/fcm/send/${a.row.id}`]);
    const left = await get().db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.row.id));
    expect(left.map((s) => s.endpoint)).toEqual([`https://fcm.googleapis.com/fcm/send/${a.row.id}`]);
    expect(await pushJobStates()).toEqual(["completed"]);
  });

  test("when every device fails with a 5xx the job fails and is retried", async () => {
    const a = await person();
    await sub(a.row.id);
    push.sendNotification.mockRejectedValue(Object.assign(new Error("down"), { statusCode: 500 }));
    await run(ev([a.row.id]));
    await drain();
    expect(await pushJobStates()).toEqual(["retry"]);
  });

  test("types with no action default to inbox only", async () => {
    const a = await person();
    await sub(a.row.id);
    await run(ev([a.row.id], { type: "spot.offer_ended" }));
    await drain();
    expect(await inbox(a.row.id)).toHaveLength(1);
    expect(mail.sent).toHaveLength(0);
    expect(await jobs(NOTIFY_EMAIL_QUEUE)).toHaveLength(0);
    expect(await jobs(NOTIFY_PUSH_QUEUE)).toHaveLength(0);
  });

  test("message.received emails a deputy, a coordinator and an assistant coordinator by default", async () => {
    const deputy = await person("personnel");
    const coord = await person("coordinator");
    const asst = await person("assistant_coordinator");
    for (const p of [deputy, coord, asst]) await sub(p.row.id);
    await run(ev([deputy.row.id, coord.row.id, asst.row.id], { type: "message.received" }));
    await drain();
    expect(mail.sent.map((m) => m.to[0]).sort(byText)).toEqual([deputy.row.email, coord.row.email, asst.row.email].sort(byText));
    expect(push.sendNotification).toHaveBeenCalledTimes(3);
  });

  test("message.received does not email an admin by default", async () => {
    const admin = await person("admin");
    const deputy = await person("personnel");
    await sub(admin.row.id);
    // An admin on the same message's recipients as a deputy: the deputy is emailed, the admin is not.
    await run(ev([admin.row.id, deputy.row.id], { type: "message.received" }));
    await drain();
    expect(await inbox(admin.row.id)).toHaveLength(1);
    expect(mail.sent.map((m) => m.to)).toEqual([[deputy.row.email]]);
    expect(push.sendNotification).toHaveBeenCalledTimes(1);
  });

  test("a stored choice wins over the default", async () => {
    const admin = await person("admin");
    const deputy = await person("personnel");
    await get().db.insert(notificationPrefs).values([
      { userId: admin.row.id, type: "message.received", email: true, push: true },
      { userId: deputy.row.id, type: "message.received", email: false, push: true },
    ]);
    await run(ev([admin.row.id, deputy.row.id], { type: "message.received" }));
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([[admin.row.email]]);

    // A role change does not flip a stored choice: the deputy made admin keeps email off, the admin made deputy keeps it on.
    mail.clear();
    await get().db.update(users).set({ role: "personnel" }).where(eq(users.id, admin.row.id));
    await get().db.update(users).set({ role: "admin" }).where(eq(users.id, deputy.row.id));
    await run(ev([admin.row.id, deputy.row.id], { type: "message.received" }));
    await drain();
    expect(mail.sent.map((m) => m.to)).toEqual([[admin.row.email]]);
  });

  test("the agency switch still turns message email off", async () => {
    const admin = await person("admin");
    const deputy = await person("personnel");
    const coord = await person("coordinator");
    await get().db.insert(notificationPrefs).values({ userId: coord.row.id, type: "message.received", email: true, push: true });
    await get().db.transaction((tx) =>
      saveAgencyNotifications(admin.actor, tx, { "message.received": { personnel: { email: false }, coordinator: { email: false } } }),
    );
    try {
      await run(ev([deputy.row.id, coord.row.id], { type: "message.received" }));
      await drain();
      expect(await inbox(deputy.row.id)).toHaveLength(1);
      expect(mail.sent).toHaveLength(0);
    } finally {
      // Later tests start from the defaults: nothing stored, so every switch is on.
      await get().db.execute(sql`update settings set value = value - 'notificationChannels'`);
    }
  });

  test("markRead refuses a malformed id with a validation error", async () => {
    const a = await person();
    await expect(get().db.transaction((tx) => markRead(a.actor, tx, ["not-a-uuid"]))).rejects.toBeInstanceOf(ValidationError);
  });

  test("an alert email without any base URL warns once and still sends", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const saved = process.env.BETTER_AUTH_URL;
    delete process.env.BETTER_AUTH_URL;
    const a = await person();
    await run(ev([a.row.id]));
    await run(ev([a.row.id]));
    await drain();
    process.env.BETTER_AUTH_URL = saved;
    expect(mail.sent).toHaveLength(2);
    expect(mail.sent[0].text).not.toContain("Open in Signal 90");
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("APP_URL"))).toHaveLength(1);
    warn.mockRestore();
  });

  test("a mandatory alert ignores preferences and quiet hours; a normal one is held until quiet hours end", async () => {
    const a = await person();
    await sub(a.row.id);
    await get().db.insert(notificationPrefs).values({ userId: a.row.id, type: "job.changed", email: false, push: false });
    await get().db.insert(quietHours).values({ userId: a.row.id, enabled: true, startTime: "00:00", endTime: "23:59" });
    // Quiet all day except the last minute, so "now" is always inside it for this test.
    vi.useFakeTimers({ toFake: ["Date"], now: agencyInstant(2027, 11, 10, 12, 0) });
    await run(ev([a.row.id], { mandatory: true }));
    vi.useRealTimers();
    await drain();
    expect(push.sendNotification).toHaveBeenCalledTimes(1);
    expect(mail.sent).toHaveLength(1);

    await get().db.update(notificationPrefs).set({ push: true, email: true }).where(eq(notificationPrefs.userId, a.row.id));
    push.sendNotification.mockClear();
    vi.useFakeTimers({ toFake: ["Date"], now: agencyInstant(2027, 11, 10, 12, 0) });
    await run(ev([a.row.id]));
    vi.useRealTimers();
    await drain();
    expect(push.sendNotification).not.toHaveBeenCalled();
    const held = (await jobs(NOTIFY_PUSH_QUEUE)).filter((j) => j.state === "created");
    expect(held).toHaveLength(1);
    expect(new Date(held[0].startAfter)).toEqual(agencyInstant(2027, 11, 10, 23, 59));
    expect(mail.sent).toHaveLength(2); // email is not held
  });

  test("nothing is sent and no inbox row is kept if the transaction rolls back", async () => {
    const a = await person();
    await sub(a.row.id);
    await expect(
      get().db.transaction(async (tx) => {
        await emit(tx, ev([a.row.id]) as never);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(push.sendNotification).not.toHaveBeenCalled();
    expect(await inbox(a.row.id)).toHaveLength(0);
    expect(await jobs(NOTIFY_EMAIL_QUEUE)).toHaveLength(0);
    expect(await jobs(NOTIFY_PUSH_QUEUE)).toHaveLength(0);
  });

  test("recipients are deduplicated and inactive users are skipped", async () => {
    const a = await person();
    const gone = await person("personnel", { active: false });
    await run(ev([a.row.id, a.row.id, gone.row.id]));
    expect(await inbox(a.row.id)).toHaveLength(1);
    expect(await inbox(gone.row.id)).toHaveLength(0);
    await drain();
    expect(mail.sent).toHaveLength(1);
  });

  test("vendors get an inbox row and email but never push", async () => {
    const v = await person("vendor");
    await sub(v.row.id);
    await run(ev([v.row.id]));
    await drain();
    expect(await inbox(v.row.id)).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  test("missing VAPID keys skip push with one warning and no crash", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    delete process.env.VAPID_PRIVATE_KEY;
    const a = await person();
    await sub(a.row.id);
    await run(ev([a.row.id]));
    await run(ev([a.row.id]));
    await drain();
    expect(push.sendNotification).not.toHaveBeenCalled();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("VAPID"))).toHaveLength(1);
    warn.mockRestore();
  });

  test("preferences, quiet hours, subscriptions and read state act only on the actor's own rows", async () => {
    const a = await person();
    const b = await person();
    const { db } = get();
    await db.transaction((tx) => setPreference(a.actor, tx, "job.changed", { email: false, push: true }));
    await db.transaction((tx) => setPreference(a.actor, tx, "job.changed", { email: true, push: false }));
    const prefs = await db.select().from(notificationPrefs);
    expect(prefs.filter((p) => p.userId === a.row.id)).toEqual([expect.objectContaining({ type: "job.changed", email: true, push: false })]);
    expect(prefs.filter((p) => p.userId === b.row.id)).toHaveLength(0);
    await expect(db.transaction((tx) => setPreference(a.actor, tx, "nope.nothing", { email: true, push: true }))).rejects.toBeInstanceOf(ValidationError);

    await db.transaction((tx) => setQuietHours(a.actor, tx, { start: "22:00", end: "06:00" }));
    expect((await db.select().from(quietHours).where(eq(quietHours.userId, a.row.id)))[0]).toMatchObject({ enabled: true, startTime: "22:00", endTime: "06:00" });
    await db.transaction((tx) => setQuietHours(a.actor, tx, null));
    expect((await db.select().from(quietHours).where(eq(quietHours.userId, a.row.id)))[0].enabled).toBe(false);
    await expect(db.transaction((tx) => setQuietHours(a.actor, tx, { start: "25:00", end: "06:00" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(db.transaction((tx) => setQuietHours(a.actor, tx, { start: "07:00", end: "07:00" }))).rejects.toBeInstanceOf(ValidationError);

    await db.transaction((tx) => subscribePush(a.actor, tx, { endpoint: "https://fcm.googleapis.com/fcm/send/own", keys: { p256dh: "k", auth: "a" } }));
    expect((await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, "https://fcm.googleapis.com/fcm/send/own")))[0].userId).toBe(a.row.id);
    await expect(db.transaction((tx) => subscribePush(a.actor, tx, { endpoint: "http://insecure", keys: { p256dh: "k", auth: "a" } }))).rejects.toBeInstanceOf(ValidationError);

    await run(ev([a.row.id, b.row.id]));
    const mine = (await inbox(a.row.id))[0];
    const theirs = (await inbox(b.row.id))[0];
    await db.transaction((tx) => markRead(a.actor, tx, [mine.id, theirs.id]));
    expect((await inbox(a.row.id))[0].readAt).not.toBeNull();
    expect((await inbox(b.row.id))[0].readAt).toBeNull();
  });

  test("Select all and Unselect all set email and push for every alert on the person's own list, and only theirs", async () => {
    const a = await person();
    const b = await person();
    const coord = await person("coordinator");
    const { db } = get();
    const own = (userId: string) => db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId));
    await db.transaction((tx) => setPreference(a.actor, tx, "job.changed", { email: true, push: false }));
    await db.transaction((tx) => setAllPreferences(a.actor, tx, false));
    const listed = personalAlertTypes(a.actor, { w9s: true }).map((t) => t.type);
    expect(new Set((await own(a.row.id)).map((p) => p.type))).toEqual(new Set(listed));
    expect((await own(a.row.id)).every((p) => !p.email && !p.push)).toBe(true);
    await db.transaction((tx) => setAllPreferences(a.actor, tx, true));
    expect((await own(a.row.id)).every((p) => p.email && p.push)).toBe(true);
    expect(await own(b.row.id)).toHaveLength(0);
    // A coordinator's list has every alert their group or the deputy group gets.
    await db.transaction((tx) => setAllPreferences(coord.actor, tx, false));
    expect((await own(coord.row.id)).map((p) => p.type).sort(byText)).toEqual(personalAlertTypes(coord.actor, { w9s: true }).map((t) => t.type).sort(byText));
    // One audit entry per click, with the choice.
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.action, "notification.setAllPreferences"), eq(auditLog.actorUserId, a.row.id)));
    expect(audit.map((r) => r.after)).toEqual([{ email: false, push: false }, { email: true, push: true }]);
  });
});
