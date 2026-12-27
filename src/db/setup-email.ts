/**
 * First-run email setup (ROLE=setup-email). Sign-in needs an emailed code, and the email server is normally set by
 * an admin inside the app, so on a new site nobody could sign in. This saves the SMTP server from SETUP_* variables,
 * as the first admin (SEED_ADMIN_EMAIL), audited like the in-app save. Afterwards the first admin uses "Forgot
 * password" on the sign-in page. With SETUP_MICROSOFT_TENANT_ID set it saves a Microsoft 365 app instead of an SMTP
 * server. Steps: docs/self-hosting.md, "First sign-in".
 *
 * Once an email server is saved it is refused, so the command cannot quietly redirect sign-in codes to another
 * server. `--replace` overrides that: the replacement is audited and every admin is alerted in the app and by email.
 */
import "../bootstrap/clean-env";
import { and, eq, sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { createDb, type Db } from "./client";
import { users } from "./schema";
import { recordAudit } from "../domain/audit/audit";
import { loadActiveActor } from "../domain/auth/sign-in-policy";
import { emit } from "../domain/notifications/notify";
import { stopBoss } from "../jobs/boss";
import { getSettings, updateSettings, type SettingsPatch } from "../domain/settings/settings";
import { microsoftProblems } from "../domain/settings/microsoft-email";
import { emailConfigProblem, emailRoute } from "../lib/email/provider";
import { errorForLog } from "../lib/log-error";

type Env = Record<string, string | undefined>;

type Need = (name: string) => string;

function smtpFromEnv(env: Env, need: Need): SettingsPatch["email"] {
  const host = need("SETUP_SMTP_HOST");
  const port = Number(env.SETUP_SMTP_PORT?.trim() || "587");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SETUP_SMTP_PORT must be a port from 1 to 65535.");
  return { provider: "smtp", smtp: { host, port, secure: env.SETUP_SMTP_SECURE === "true", user: env.SETUP_SMTP_USER?.trim() ?? "", password: env.SETUP_SMTP_PASSWORD ?? "" } };
}

function microsoftFromEnv(need: Need): SettingsPatch["email"] {
  const microsoft = {
    tenantId: need("SETUP_MICROSOFT_TENANT_ID"),
    clientId: need("SETUP_MICROSOFT_CLIENT_ID"),
    clientSecret: need("SETUP_MICROSOFT_CLIENT_SECRET"),
    secretExpiresOn: need("SETUP_MICROSOFT_SECRET_EXPIRES"),
  };
  const problems = Object.values(microsoftProblems(microsoft, false));
  if (problems.length) throw new Error(`Check the SETUP_MICROSOFT_ settings. ${problems.join(" ")}`);
  return { provider: "microsoft365", microsoft };
}

export async function setupEmail(db: Db, env: Env, opts: { replace?: boolean } = {}): Promise<void> {
  const need = (name: string) => {
    const v = env[name]?.trim();
    if (!v) throw new Error(`${name} is not set.`);
    return v;
  };
  const email = need("SEED_ADMIN_EMAIL").toLowerCase();
  const from = need("SETUP_EMAIL_FROM");
  const chosen = env.SETUP_MICROSOFT_TENANT_ID?.trim() ? microsoftFromEnv(need) : smtpFromEnv(env, need);
  await db.transaction(async (tx) => {
    const [u] = await tx.select({ id: users.id }).from(users).where(eq(sql`lower(${users.email})`, email));
    const admin = u ? await loadActiveActor(tx, u.id) : null;
    if (admin?.role !== "admin") throw new Error(`No active admin account for ${email}. Run the release step with SEED_ADMIN_EMAIL set first.`);
    const before = (await getSettings(tx)).email;
    const configured = emailConfigProblem(before) === null;
    if (configured && !opts.replace) {
      throw new Error(`An email server is already saved: email goes out through ${emailRoute(before)}. Change it in the app (Management, System, Email), or run this again with --replace.`);
    }
    const after = (await updateSettings(admin, tx, { email: { ...chosen, from } })).email;
    if (!configured) return;
    type Saved = typeof before;
    const hostOf = (e: Saved) => (e.provider === "smtp" ? e.smtp.host : null);
    // Named, so moving mail to another organization's Microsoft 365 shows.
    const route = (e: Saved) => (e.provider === "microsoft365" ? `${emailRoute(e)} (tenant ${e.microsoft.tenantId})` : emailRoute(e));
    await recordAudit(tx, {
      actor: admin,
      action: "settings.email_replaced",
      entityType: "settings",
      entityId: "email",
      before: { provider: before.provider, host: hostOf(before), from: before.from },
      after: { provider: after.provider, host: hostOf(after), from },
      reason: "setup-email --replace from the server command line",
    });
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "admin"), eq(users.active, true)));
    await emit(tx, {
      recipients: admins.map((a) => a.id),
      type: "settings.email_replaced",
      title: "The email server was replaced",
      body: `The saved email server was replaced from the server's command line. Email went out through ${route(before)} and now goes out through ${route(after)}. If no one at the agency did this, change it back in Management, System, Email and tell your IT staff.`,
      link: "/admin/system/email",
      mandatory: true,
    });
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  const db = createDb(url);
  try {
    await setupEmail(db, process.env, { replace: process.argv.slice(2).includes("--replace") });
    console.log("setup-email: the email server is saved. Sign in with Forgot password to set the first admin's password.");
  } catch (err) {
    console.error("setup-email failed:", errorForLog(err));
    process.exitCode = 1;
  } finally {
    // The admins' alert starts pg-boss (emit); stop it too, or the process never exits.
    await stopBoss().catch((err) => {
      console.error("setup-email: could not stop the job queue:", errorForLog(err));
      process.exitCode = 1;
    });
    await db.$client.end();
  }
}
