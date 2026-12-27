import { beforeAll, describe, expect, test } from "vitest";
import { spawn } from "node:child_process";
import { and, desc, eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { auditLog, notifications, users } from "@/db/schema";
import { setupEmail } from "@/db/setup-email";
import { getSettings } from "@/domain/settings/settings";
import { decryptSecret } from "@/lib/crypto/secrets";
import { byText } from "@/lib/sort";

describe("first-run email setup (ROLE=setup-email)", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let adminId: string;
  beforeAll(async () => {
    const [a] = await get().db.insert(users).values({ name: "Administrator", email: "admin@county.example", role: "admin" }).returning();
    adminId = a.id;
  });

  test("saves the SMTP server as the first admin, with the password encrypted and the change audited", async () => {
    const { db } = get();
    await setupEmail(db, {
      SEED_ADMIN_EMAIL: "Admin@County.example",
      SETUP_EMAIL_FROM: "Signal 90 <noreply@county.example>",
      SETUP_SMTP_HOST: "smtp.county.example",
      SETUP_SMTP_PORT: "587",
      SETUP_SMTP_USER: "extraduty",
      SETUP_SMTP_PASSWORD: "placeholder-password",
    });
    const s = await db.transaction((tx) => getSettings(tx));
    expect(s.email).toMatchObject({ provider: "smtp", from: "Signal 90 <noreply@county.example>", smtp: { host: "smtp.county.example", port: 587, secure: false, user: "extraduty" } });
    expect(s.email.smtp.passwordEnc).not.toContain("placeholder-password");
    expect(decryptSecret(s.email.smtp.passwordEnc, "email.smtpPassword")).toBe("placeholder-password");
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.action, "settings.update"), eq(auditLog.actorUserId, adminId)));
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain("placeholder-password");
  });

  test("a second run is refused while an email server is saved, and nothing changes", async () => {
    const { db } = get();
    const before = (await db.transaction((tx) => getSettings(tx))).email;
    await expect(
      setupEmail(db, { SEED_ADMIN_EMAIL: "admin@county.example", SETUP_EMAIL_FROM: "x@relay.example", SETUP_SMTP_HOST: "relay.example" }),
    ).rejects.toThrow(/already saved.*--replace/);
    expect((await db.transaction((tx) => getSettings(tx))).email).toEqual(before);
  });

  test("with --replace it saves, audits the replacement and alerts every admin in the app and by email", async () => {
    const { db } = get();
    const [second] = await db.insert(users).values({ name: "Second Admin", email: "admin2@county.example", role: "admin" }).returning();
    await setupEmail(db, { SEED_ADMIN_EMAIL: "admin@county.example", SETUP_EMAIL_FROM: "x@county.example", SETUP_SMTP_HOST: "smtp2.county.example" }, { replace: true });
    expect((await db.transaction((tx) => getSettings(tx))).email.smtp.host).toBe("smtp2.county.example");
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "settings.email_replaced"));
    expect(audit).toMatchObject({ actorUserId: adminId, before: { host: "smtp.county.example" }, after: { host: "smtp2.county.example" } });
    const alerts = await db.select().from(notifications).where(eq(notifications.type, "settings.email_replaced"));
    expect(alerts.map((a) => a.userId).sort(byText)).toEqual([adminId, second.id].sort(byText));
    const queued = await db.execute<{ n: number }>(sql`select count(*)::int as n from pgboss.job where name = 'notify.email'`);
    expect(queued.rows[0].n).toBe(2);
  });

  test("refuses without the first admin or the server details", async () => {
    const { db } = get();
    await expect(setupEmail(db, { SEED_ADMIN_EMAIL: "nobody@county.example", SETUP_EMAIL_FROM: "a@b.example", SETUP_SMTP_HOST: "h" })).rejects.toThrow(/admin/);
    await expect(setupEmail(db, { SEED_ADMIN_EMAIL: "admin@county.example", SETUP_EMAIL_FROM: "a@b.example" })).rejects.toThrow(/SETUP_SMTP_HOST/);
  });

  test("saves a Microsoft 365 app the same way, so an ended client secret can be replaced when no admin can sign in", async () => {
    const { db } = get();
    const env = {
      SEED_ADMIN_EMAIL: "admin@county.example",
      SETUP_EMAIL_FROM: "mailer@county.example",
      SETUP_MICROSOFT_TENANT_ID: "11111111-2222-3333-4444-555555555555",
      SETUP_MICROSOFT_CLIENT_ID: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      SETUP_MICROSOFT_CLIENT_SECRET: "made~up~secret",
      SETUP_MICROSOFT_SECRET_EXPIRES: "2028-12-01",
    };
    await expect(setupEmail(db, env)).rejects.toThrow(/already saved: email goes out through the email server smtp2\.county\.example.*--replace/);
    await expect(setupEmail(db, { ...env, SETUP_MICROSOFT_CLIENT_SECRET: "" }, { replace: true })).rejects.toThrow("SETUP_MICROSOFT_CLIENT_SECRET is not set.");
    await expect(setupEmail(db, { ...env, SETUP_MICROSOFT_SECRET_EXPIRES: "12/1/2028" }, { replace: true })).rejects.toThrow("Enter the day the client secret expires.");
    await setupEmail(db, env, { replace: true });
    const e = (await db.transaction((tx) => getSettings(tx))).email;
    expect(e).toMatchObject({ provider: "microsoft365", from: "mailer@county.example", microsoft: { tenantId: env.SETUP_MICROSOFT_TENANT_ID, clientId: env.SETUP_MICROSOFT_CLIENT_ID, secretExpiresOn: "2028-12-01" } });
    expect(decryptSecret(e.microsoft.clientSecretEnc, "email.microsoftSecret")).toBe("made~up~secret");
    const [last] = await db.select().from(notifications).where(eq(notifications.type, "settings.email_replaced")).orderBy(desc(notifications.createdAt)).limit(1);
    expect(last.body).toContain("Email went out through the email server smtp2.county.example and now goes out through Microsoft 365 (tenant 11111111-2222-3333-4444-555555555555).");
  });

  test("run from the command line with --replace, it alerts the admins and then exits", async () => {
    const { url, db } = get();
    const alertsBefore = (await db.select().from(notifications).where(eq(notifications.type, "settings.email_replaced"))).length;
    const child = spawn(
      process.execPath,
      ["node_modules/tsx/dist/cli.mjs", "--tsconfig", "tsconfig.node.json", "src/db/setup-email.ts", "--replace"],
      {
        env: {
          ...process.env,
          DATABASE_URL: url,
          SEED_ADMIN_EMAIL: "admin@county.example",
          SETUP_EMAIL_FROM: "x@county.example",
          SETUP_SMTP_HOST: "smtp3.county.example",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    const exited = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => child.kill(), 45_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    expect(exited, output).toBe(0);
    expect(output).toContain("the email server is saved");
    expect((await db.transaction((tx) => getSettings(tx))).email.smtp.host).toBe("smtp3.county.example");
    // Both admins are alerted, so the script started the job queue: the case that used to keep it running.
    const alerts = await db.select().from(notifications).where(eq(notifications.type, "settings.email_replaced"));
    expect(alerts.length - alertsBefore).toBe(2);
  }, 60_000);
});
