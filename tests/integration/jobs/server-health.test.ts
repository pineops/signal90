import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { saveNotificationChannels, updateSettings } from "@/domain/settings/settings";
import { CATALOG, agencyChannelOn } from "@/domain/notifications/catalog";
import { notifications, users } from "@/db/schema";
import { serverHealthTick } from "@/jobs/server-health";
import { agencyStamp } from "@/domain/time/agency-time";
import { byText } from "@/lib/sort";
import { makeUser } from "../users/helpers";

const HOUR = 3_600_000;
const NOW = new Date("2035-03-10T12:00:00Z");
const NEVER = "No backup has finished on this server yet. Set up the nightly backup (self-hosting guide, Backups).";

describe("server health tick", () => {
  const get = useTestDb();
  const { drainNotifications } = useEmailQueue(get);
  let dir: string;
  let admins: string[];
  let others: string[];
  const prevEnv = process.env.APP_ENV;

  beforeAll(async () => {
    const db = get().db;
    admins = [(await makeUser(db, "admin", "sh-admin1@example.test")).row.id, (await makeUser(db, "admin", "sh-admin2@example.test")).row.id];
    const gone = (await makeUser(db, "admin", "sh-admin-gone@example.test")).row.id;
    await db.update(users).set({ active: false }).where(eq(users.id, gone));
    others = [(await makeUser(db, "coordinator", "sh-coord@example.test")).row.id, (await makeUser(db, "personnel", "sh-deputy@example.test")).row.id];
  });
  beforeEach(() => {
    process.env.APP_ENV = "production";
    dir = mkdtempSync(join(tmpdir(), "s90-health-"));
  });
  afterEach(async () => {
    rmSync(dir, { recursive: true, force: true });
    await get().db.delete(notifications).where(sql`${notifications.type} like 'server.%'`);
  });
  afterAll(() => {
    if (prevEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = prevEnv;
  });

  const free = (percent: number) => () => Promise.resolve({ bavail: percent, blocks: 100, bsize: 4096 });
  const roomy = free(50);
  const marker = (text: string) => writeFileSync(join(dir, ".last-backup"), text);
  const unread = (type: string) =>
    get().db.select().from(notifications).where(and(eq(notifications.type, type), isNull(notifications.readAt)));
  const tick = (statfs = roomy) => serverHealthTick(NOW, { dataDir: dir, statfs });

  test("a marker 27 hours old: each active admin has one backup alert, and nobody else", async () => {
    const at = new Date(NOW.getTime() - 27 * HOUR);
    marker(`${at.toISOString()}\n`);
    await tick();
    const rows = await unread("server.backup_overdue");
    expect(rows.map((r) => r.userId).sort((a, b) => a.localeCompare(b))).toEqual([...admins].sort((a, b) => a.localeCompare(b)));
    expect(rows[0].title).toBe("No recent backup");
    expect(rows[0].body).toBe(
      `The last backup finished ${agencyStamp(at)}. Backups should finish every night. Check the backup job on the server (self-hosting guide, Backups).`,
    );
    for (const id of others) expect(await get().db.select().from(notifications).where(eq(notifications.userId, id))).toEqual([]);
    expect(await unread("server.disk_low")).toEqual([]);
  });

  test("a marker 1 hour old: no alert", async () => {
    marker(new Date(NOW.getTime() - HOUR).toISOString());
    await tick();
    expect(await unread("server.backup_overdue")).toEqual([]);
  });

  test.each([
    ["no marker", null],
    ["an empty marker", ""],
    ["a marker that is not a date", "not a date\n"],
    ["a marker dated 2 hours in the future", new Date(NOW.getTime() + 2 * HOUR).toISOString()],
  ])("%s: says no backup has finished yet, without throwing", async (_name, text) => {
    if (text !== null) marker(text);
    await expect(tick()).resolves.toBeUndefined();
    const rows = await unread("server.backup_overdue");
    expect(rows).toHaveLength(admins.length);
    expect(rows[0].body).toBe(NEVER);
  });

  test("5 percent free: admins get one disk alert", async () => {
    marker(NOW.toISOString());
    await tick(free(5));
    const rows = await unread("server.disk_low");
    expect(rows).toHaveLength(admins.length);
    expect(rows[0].title).toBe("Server disk nearly full");
    expect(rows[0].body).toBe("Only 5% of the server's disk is free. Free some space or enlarge the disk before uploads and backups fail.");
    expect(await unread("server.backup_overdue")).toEqual([]);
  });

  test("the percent is rounded down", async () => {
    marker(NOW.toISOString());
    await tick(() => Promise.resolve({ bavail: 99, blocks: 1000, bsize: 4096 }));
    expect((await unread("server.disk_low"))[0].body).toContain("Only 9% of");
  });

  test("a disk that cannot be read does not stop the backup check or throw", async () => {
    await expect(tick(() => Promise.reject(new Error("ENOENT")))).resolves.toBeUndefined();
    expect(await unread("server.disk_low")).toEqual([]);
    expect(await unread("server.backup_overdue")).toHaveLength(admins.length);
  });

  test("both alerts are locked on: the agency cannot switch them off, and a stored off switch is ignored", async () => {
    for (const type of ["server.backup_overdue", "server.disk_low"] as const) {
      expect(CATALOG[type].locked).toBeTruthy();
      expect(agencyChannelOn({ [type]: { admin: { email: false, push: false } } }, type, "admin", "email")).toBe(true);
      const admin = (await makeUser(get().db, "admin", `sh-save-${type}@example.test`)).actor;
      await expect(get().db.transaction((tx) => saveNotificationChannels(admin, tx, { [type]: { admin: { email: false } } }))).rejects.toThrow(/cannot be turned off/);
    }
  });

  test("the alert reaches each admin by email", async () => {
    const mail = createMemorySender();
    setEmailSender(mail);
    await tick();
    await drainNotifications();
    const to = mail.sent.filter((m) => m.subject.includes("No recent backup")).flatMap((m) => m.to);
    expect(to).toEqual(expect.arrayContaining(["sh-admin1@example.test", "sh-admin2@example.test"]));
    expect(to).not.toContain("sh-coord@example.test");
  });

  test("any other environment does nothing", async () => {
    process.env.APP_ENV = "staging";
    await tick(free(1));
    expect(await get().db.select().from(notifications).where(sql`${notifications.type} like 'server.%'`)).toEqual([]);
  });

  describe("the Microsoft 365 client secret", () => {
    /** NOW is March 10, 2035, agency time. */
    const save = (secretExpiresOn: string, provider: "microsoft365" | "smtp") =>
      get().db.transaction((tx) => updateSettings({ userId: admins[0], role: "admin", rankId: null, vendorId: null }, tx, { email: { provider, microsoft: { secretExpiresOn } } }));
    const endsOn = async (secretExpiresOn: string, provider: "microsoft365" | "smtp" = "microsoft365") => {
      const db = get().db;
      await save(secretExpiresOn, provider);
      await db.delete(notifications).where(eq(notifications.type, "server.email_secret_expiring"));
      marker(NOW.toISOString());
      await tick();
      return unread("server.email_secret_expiring");
    };
    afterAll(() => save("", "smtp"));

    test("each admin is reminded 30 and 14 days before it ends, and every day of the last week", async () => {
      const active = (await get().db.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.active, true)))).map((u) => u.id);
      for (const day of ["2035-04-09", "2035-03-24", "2035-03-17", "2035-03-16", "2035-03-10"]) expect((await endsOn(day)).map((r) => r.userId).sort(byText), day).toEqual(active.toSorted(byText));
      for (const day of ["2035-04-10", "2035-04-08", "2035-03-25", "2035-03-23", "2035-03-18"]) expect(await endsOn(day), day).toEqual([]);
      const [row] = await endsOn("2035-03-17");
      expect(row).toMatchObject({ title: "Email secret expires Mar 17, 2035", link: "/admin/system/email" });
      expect(row.body).toContain("sign-in codes included");
    });

    test("once it has ended the reminder comes every day and says so", async () => {
      expect((await endsOn("2035-03-01"))[0].title).toBe("Email secret expired Mar 1, 2035");
    });

    test("nothing is said when email goes out another way", async () => {
      expect(await endsOn("2035-03-10", "smtp")).toEqual([]);
    });
  });
});
