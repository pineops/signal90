import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { createDb, type Db } from "@/db/client";
import { migrationsFolder } from "@/db/migrate";
import { calendarBusy, calendarFeeds, settings, undeliveredAlerts, users } from "@/db/schema";
import { rotateSecretsKey } from "@/db/rotate-secrets-key";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { setCalendarFeed } from "@/domain/planning/calendar";
import { EMAIL_QUEUE, NOTIFY_PUSH_QUEUE, queueEmail } from "@/jobs/boss";
import { decryptSecretWith, encryptSecret, encryptSecretWith } from "@/lib/crypto/secrets";

const oldKey = () => Buffer.from(process.env.SECRETS_KEY!, "base64");
/** One new key for the file: values the first test moved stay readable in the second. */
const newKey = randomBytes(32);
/** A value as 0.25.1 saved it: no mark and no purpose. */
function oldFormat(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", oldKey(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

describe("SECRETS_KEY change", () => {
  const get = useTestDb();
  useEmailQueue(get);

  /** Saves one of everything SECRETS_KEY protects, under the current (old) key. */
  async function fill(db: Db) {
    const admin = (await makeUser(db, "admin", `rot-${randomBytes(3).toString("hex")}@example.test`)).actor;
    await db.transaction((tx) => updateSettings(admin, tx, { email: { apiKey: "provider-key", microsoft: { clientSecret: "client-secret" }, smtp: { password: "smtp-pass" } }, mapProvider: { provider: "google", browserKey: "browser-key", serverKey: "server-key" } }));
    await db.transaction((tx) => setCalendarFeed(admin, tx, "https://calendar.example.test/a.ics"));
    const [alert] = await db.insert(undeliveredAlerts).values({ userId: admin.userId, queue: NOTIFY_PUSH_QUEUE, data: { enc: encryptSecret(JSON.stringify({ title: "Kept alert" }), "queue.notify") } }).returning();
    return { admin, alert };
  }

  async function read(db: Db, key: Buffer, userId: string, alertId: string) {
    const s = await db.transaction((tx) => getSettings(tx));
    const [feed] = await db.select().from(calendarFeeds).where(eq(calendarFeeds.userId, userId));
    const [alert] = await db.select().from(undeliveredAlerts).where(eq(undeliveredAlerts.id, alertId));
    return {
      apiKey: decryptSecretWith(key, s.email.apiKeyEnc, "email.apiKey"),
      smtp: decryptSecretWith(key, s.email.smtp.passwordEnc, "email.smtpPassword"),
      microsoft: decryptSecretWith(key, s.email.microsoft.clientSecretEnc, "email.microsoftSecret"),
      browser: decryptSecretWith(key, s.mapProvider.browserKeyEnc, "map.browserKey"),
      server: decryptSecretWith(key, s.mapProvider.serverKeyEnc, "map.serverKey"),
      feed: decryptSecretWith(key, feed.urlEnc!, `calendar.feed:${userId}`),
      alert: decryptSecretWith(key, alert.data.enc, "queue.notify"),
    };
  }
  const plain = { apiKey: "provider-key", smtp: "smtp-pass", microsoft: "client-secret", browser: "browser-key", server: "server-key", feed: "https://calendar.example.test/a.ics", alert: JSON.stringify({ title: "Kept alert" }) };

  test("moves every store to the new key, in live and in training, and a rerun moves nothing", async () => {
    const { db: live, url } = get();
    await live.execute(sql`create database rotate_secrets_training`);
    const training = createDb(url.replace(/\/test$/, "/rotate_secrets_training"));
    try {
      await migrate(training, { migrationsFolder });

      const l = await fill(live);
      const t = await fill(training);
      await live.transaction((tx) => queueEmail(tx, { to: ["someone@example.test"], subject: "Queued", text: "t", html: "<p>t</p>" }));
      // A failed job can still be retried (pg-boss counts it as live), so it moves too.
      await live.execute(sql`update pgboss.job set state = 'failed' where name = ${EMAIL_QUEUE} and state = 'created'`);
      // One value saved before 0.26.0, in the old format.
      const [row] = await live.select().from(settings).limit(1);
      const value = row.value as { email: { apiKeyEnc: string } };
      value.email.apiKeyEnc = oldFormat("provider-key");
      await live.update(settings).set({ value }).where(eq(settings.id, row.id));

      const r = await rotateSecretsKey(live, oldKey(), newKey);
      expect(r).toEqual({ moved: 8, alreadyNew: 0, failed: [], cleared: [] });
      // Training has no job queue yet: its other stores still move.
      expect(await rotateSecretsKey(training, oldKey(), newKey)).toEqual({ moved: 7, alreadyNew: 0, failed: [], cleared: [] });

      expect(await read(live, newKey, l.admin.userId, l.alert.id)).toEqual(plain);
      expect(await read(training, newKey, t.admin.userId, t.alert.id)).toEqual(plain);
      const [job] = (await live.execute<{ enc: string }>(sql`select data->>'enc' as enc from pgboss.job where name = ${EMAIL_QUEUE} and state = 'failed'`)).rows;
      expect(JSON.parse(decryptSecretWith(newKey, job.enc, "queue.email"))).toMatchObject({ subject: "Queued" });
      await expect(read(live, oldKey(), l.admin.userId, l.alert.id)).rejects.toThrow();

      expect(await rotateSecretsKey(live, oldKey(), newKey)).toEqual({ moved: 0, alreadyNew: 8, failed: [], cleared: [] });
    } finally {
      await training.$client.end();
    }
  });

  test("a rerun after an interruption picks up the rest, and an unreadable value is listed by name only", async () => {
    const { db } = get();

    const { admin, alert } = await fill(db);
    // Interrupted: the settings row was already moved. Another person's feed was saved under some other key.
    await rotateSecretsKey(db, oldKey(), newKey);
    await db.transaction((tx) => setCalendarFeed(admin, tx, "https://calendar.example.test/a.ics"));
    const other = (await makeUser(db, "personnel", "rot-broken@example.test")).actor;
    const [broken] = await db
      .insert(calendarFeeds)
      .values({ userId: other.userId, urlEnc: encryptSecretWith(randomBytes(32), "https://calendar.example.test/secret-link.ics", `calendar.feed:${other.userId}`) })
      .returning();

    const r = await rotateSecretsKey(db, oldKey(), newKey);
    expect(r.moved).toBe(1);
    expect(r.failed).toEqual([`calendar feed ${broken.id}`]);
    expect(JSON.stringify(r)).not.toContain("secret-link");
    expect((await read(db, newKey, admin.userId, alert.id)).feed).toBe(plain.feed);
    await db.delete(calendarFeeds).where(eq(calendarFeeds.id, broken.id));
    await db.delete(users).where(eq(users.id, other.userId)).catch(() => {});
  });

  test("in training, a value neither key opens is cleared, not failed, so live never waits on it", async () => {
    const { db } = get();
    const { admin } = await fill(db);
    const stranger = randomBytes(32);
    const other = (await makeUser(db, "personnel", "rot-train@example.test")).actor;
    const [feed] = await db
      .insert(calendarFeeds)
      .values({ userId: other.userId, urlEnc: encryptSecretWith(stranger, "https://calendar.example.test/t.ics", `calendar.feed:${other.userId}`), lastError: "old" })
      .returning();
    await db.insert(calendarBusy).values({ feedId: feed.id, startAt: new Date(), endAt: new Date(Date.now() + 3_600_000), title: "Busy" });
    const [alert] = await db.insert(undeliveredAlerts).values({ userId: admin.userId, queue: NOTIFY_PUSH_QUEUE, data: { enc: encryptSecretWith(stranger, "{}", "queue.notify") } }).returning();

    const r = await rotateSecretsKey(db, oldKey(), newKey, { clearUnreadable: true });
    expect(r.failed).toEqual([]);
    expect(r.cleared).toEqual([`calendar feed ${feed.id}`, `kept alert ${alert.id}`]);
    const [cleared] = await db.select().from(calendarFeeds).where(eq(calendarFeeds.id, feed.id));
    expect([cleared.urlEnc, cleared.lastError]).toEqual([null, null]);
    expect(await db.select().from(calendarBusy).where(eq(calendarBusy.feedId, feed.id))).toEqual([]);
    expect(await db.select().from(undeliveredAlerts).where(eq(undeliveredAlerts.id, alert.id))).toEqual([]);
    await db.delete(calendarFeeds).where(eq(calendarFeeds.id, feed.id));
    await db.delete(users).where(eq(users.id, other.userId)).catch(() => {});
  });

  test("in live, an unreadable queued alert stays and fails until the operator chooses to drop it; other values still fail", async () => {
    const { db } = get();
    const { admin } = await fill(db);
    const stranger = randomBytes(32);
    const [alert] = await db.insert(undeliveredAlerts).values({ userId: admin.userId, queue: NOTIFY_PUSH_QUEUE, data: { enc: encryptSecretWith(stranger, "{}", "queue.notify") } }).returning();
    const other = (await makeUser(db, "personnel", "rot-live@example.test")).actor;
    const [feed] = await db
      .insert(calendarFeeds)
      .values({ userId: other.userId, urlEnc: encryptSecretWith(stranger, "https://calendar.example.test/l.ics", `calendar.feed:${other.userId}`) })
      .returning();

    const kept = await rotateSecretsKey(db, oldKey(), newKey);
    expect(kept.failed).toEqual([`calendar feed ${feed.id}`, `kept alert ${alert.id}`]);
    expect(await db.select().from(undeliveredAlerts).where(eq(undeliveredAlerts.id, alert.id))).toHaveLength(1);

    const dropped = await rotateSecretsKey(db, oldKey(), newKey, { dropUnreadableQueue: true });
    expect(dropped.failed).toEqual([`calendar feed ${feed.id}`]);
    expect(dropped.cleared).toEqual([`kept alert ${alert.id}`]);
    expect(await db.select().from(undeliveredAlerts).where(eq(undeliveredAlerts.id, alert.id))).toEqual([]);
    await db.delete(calendarFeeds).where(eq(calendarFeeds.id, feed.id));
    await db.delete(users).where(eq(users.id, other.userId)).catch(() => {});
  });
});
