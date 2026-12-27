import { beforeAll, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import type { Actor } from "@/domain/actor";
import { auditLog } from "@/db/schema";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import type { RequestContext } from "@/domain/training/mode";
import { decryptSecret } from "@/lib/crypto/secrets";
import { runInRequest } from "@/ui/shell/request";
import { saveEmailAction, type EmailForm } from "@/app/(app)/admin/system/_system/actions";

/** The Microsoft 365 fields as the form sends them for another provider. */
const NO_APP = { tenantId: "", clientId: "", clientSecret: "", secretExpiresOn: "" };

describe("saveEmailAction: the write-only API key", () => {
  const get = useTestDb();
  let admin: Actor;
  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "email-admin@example.test")).actor;
  });

  const form = (apiKey: string): EmailForm => ({
    provider: "postmark",
    from: "Signal 90 <noreply@agency.example>",
    host: "",
    port: "",
    secure: false,
    user: "",
    password: "",
    clearPassword: false,
    apiKey,
    clearApiKey: false,
    region: "",
    ...NO_APP,
  });

  const save = (f: EmailForm) => {
    const ctx: RequestContext = { sessionId: "test", user: admin, actor: admin, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) };
    return runInRequest(ctx, () => saveEmailAction(f));
  };
  const savedKey = async () => {
    const enc = (await get().db.transaction((tx) => getSettings(tx))).email.apiKeyEnc;
    return enc ? decryptSecret(enc, "email.apiKey") : "";
  };

  test("a new key replaces the saved one, trimmed", async () => {
    expect(await save(form(" first-key "))).toMatchObject({ ok: true });
    expect(await savedKey()).toBe("first-key");
    expect(await save(form("second-key"))).toMatchObject({ ok: true });
    expect(await savedKey()).toBe("second-key");
  });

  test("a blank key keeps the saved one", async () => {
    expect(await save(form(""))).toMatchObject({ ok: true });
    expect(await savedKey()).toBe("second-key");
  });

  test("a key of only spaces keeps the saved one", async () => {
    expect(await save(form("   "))).toMatchObject({ ok: true });
    expect(await savedKey()).toBe("second-key");
  });
});

describe("saveEmailAction: the SMTP password belongs to its host", () => {
  const get = useTestDb();
  let admin: Actor;
  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "smtp-admin@example.test")).actor;
  });

  const form = (host: string, password = ""): EmailForm => ({
    provider: "smtp",
    from: "Signal 90 <noreply@agency.example>",
    host,
    port: "587",
    secure: false,
    user: "relay-user",
    password,
    clearPassword: false,
    apiKey: "",
    clearApiKey: false,
    region: "",
    ...NO_APP,
  });

  const save = (f: EmailForm) => {
    const ctx: RequestContext = { sessionId: "test", user: admin, actor: admin, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) };
    return runInRequest(ctx, () => saveEmailAction(f));
  };
  const savedPassword = async () => {
    const enc = (await get().db.transaction((tx) => getSettings(tx))).email.smtp.passwordEnc;
    return enc ? decryptSecret(enc, "email.smtpPassword") : "";
  };

  test("a blank password keeps the saved one while the host stays the same", async () => {
    expect(await save(form("mail.agency.example", "relay-secret"))).toEqual({ ok: true, message: "Email settings saved." });
    expect(await save(form(" Mail.Agency.example "))).toEqual({ ok: true, message: "Email settings saved." });
    expect(await savedPassword()).toBe("relay-secret");
  });

  test("a new host removes the saved password unless a new one is typed, and says so", async () => {
    expect(await save(form("mail.first.example", "first-secret"))).toMatchObject({ ok: true });
    expect(await save(form("mail.elsewhere.example"))).toEqual({ ok: true, message: "Email settings saved. The host changed, so the saved password was removed." });
    expect(await savedPassword()).toBe("");
    expect(await save(form("mail.agency.example", "relay-secret"))).toMatchObject({ ok: true });
    expect(await save(form("mail.other.example", "other-secret"))).toEqual({ ok: true, message: "Email settings saved." });
    expect(await savedPassword()).toBe("other-secret");
  });
});

describe("saveEmailAction: Microsoft 365 with an app registration (owner decision 2026-12-26)", () => {
  const get = useTestDb();
  let admin: Actor;
  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "m365-admin@example.test")).actor;
  });

  const APP = { tenantId: "11111111-2222-3333-4444-555555555555", clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", clientSecret: "made~up~secret", secretExpiresOn: "2028-12-01" };
  const form = (over: Partial<EmailForm> = {}): EmailForm => ({
    provider: "microsoft365",
    from: "Signal 90 <mailer@agency.example>",
    host: "smtp.agency.example",
    port: "587",
    secure: false,
    user: "relay-user",
    password: "",
    clearPassword: false,
    apiKey: "",
    clearApiKey: false,
    region: "",
    ...APP,
    ...over,
  });
  const save = (f: EmailForm) => {
    const ctx: RequestContext = { sessionId: "test", user: admin, actor: admin, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) };
    return runInRequest(ctx, () => saveEmailAction(f));
  };
  const saved = async () => (await get().db.transaction((tx) => getSettings(tx))).email;

  test("a form with nothing filled in names every field and saves nothing", async () => {
    expect(await save(form(NO_APP))).toMatchObject({ ok: false, fields: { tenantId: expect.any(String), clientId: expect.any(String), clientSecret: expect.any(String), secretExpiresOn: expect.any(String) } });
    expect((await saved()).provider).toBe("smtp");
  });

  test("the app is saved with its secret encrypted and out of the audit log, and the SMTP server stays saved to go back to", async () => {
    expect(await save(form({ provider: "smtp", password: "relay-secret", ...NO_APP }))).toMatchObject({ ok: true });
    expect(await save(form({ tenantId: ` ${APP.tenantId} `, clientSecret: " made~up~secret " }))).toEqual({ ok: true, message: "Email settings saved." });
    const e = await saved();
    expect(e).toMatchObject({ provider: "microsoft365", microsoft: { tenantId: APP.tenantId, clientId: APP.clientId, secretExpiresOn: "2028-12-01" }, smtp: { host: "smtp.agency.example", user: "relay-user" } });
    expect(decryptSecret(e.microsoft.clientSecretEnc, "email.microsoftSecret")).toBe("made~up~secret");
    expect(decryptSecret(e.smtp.passwordEnc, "email.smtpPassword")).toBe("relay-secret");
    const log = JSON.stringify(await get().db.select().from(auditLog).where(eq(auditLog.action, "settings.update")));
    expect(log).toContain("[encrypted, changed]");
    expect(log).not.toContain("made~up~secret");
    expect(log).not.toContain(e.microsoft.clientSecretEnc);
  });

  test("a blank secret keeps the saved one, and a save for another provider leaves the app as it was", async () => {
    const before = (await saved()).microsoft;
    expect(await save(form({ clientSecret: "", secretExpiresOn: "2028-12-31" }))).toMatchObject({ ok: true });
    expect((await saved()).microsoft).toEqual({ ...before, secretExpiresOn: "2028-12-31" });
    expect(await save(form({ provider: "smtp", ...NO_APP }))).toMatchObject({ ok: true });
    expect(await saved()).toMatchObject({ provider: "smtp", microsoft: { ...before, secretExpiresOn: "2028-12-31" } });
  });

  test("another tenant or client ID needs its own secret: the saved one belongs to the app it was entered for", async () => {
    const before = await saved();
    for (const over of [{ clientId: "99999999-bbbb-cccc-dddd-eeeeeeeeeeee" }, { tenantId: "agency.example" }]) {
      expect(await save(form({ ...over, clientSecret: "" }))).toMatchObject({ ok: false, fields: { clientSecret: "Enter the client secret's value." } });
    }
    expect(await saved()).toEqual(before);
    // The same IDs in capitals are the same app.
    expect(await save(form({ tenantId: APP.tenantId.toUpperCase(), clientId: APP.clientId.toUpperCase(), clientSecret: "" }))).toMatchObject({ ok: true });
  });

  test("a blank secret is checked against the app another admin is saving at the same moment", async () => {
    let second: ReturnType<typeof save> | undefined;
    await get().db.transaction(async (tx) => {
      await updateSettings(admin, tx, { email: { microsoft: { clientId: "99999999-bbbb-cccc-dddd-eeeeeeeeeeee", clientSecret: "other~app~secret" } } });
      second = save(form({ clientSecret: "" }));
      // Long enough for the second save to read the settings, or to start waiting for this one.
      await new Promise((r) => setTimeout(r, 500));
    });
    expect(await second).toMatchObject({ ok: false, fields: { clientSecret: "Enter the client secret's value." } });
    expect(await save(form())).toMatchObject({ ok: true });
  });

  test("settings saved before 0.31.0 have no Microsoft 365 app: they read and save as before", async () => {
    expect(await save(form({ provider: "smtp", ...NO_APP }))).toMatchObject({ ok: true });
    await get().db.execute(sql`update settings set value = value #- '{email,microsoft}'`);
    expect(await saved()).toMatchObject({ provider: "smtp", smtp: { host: "smtp.agency.example" }, microsoft: { tenantId: "", clientId: "", clientSecretEnc: "", secretExpiresOn: "" } });
    expect(await save(form({ provider: "smtp", user: "relay-2", ...NO_APP }))).toMatchObject({ ok: true });
    expect((await saved()).smtp.user).toBe("relay-2");
  });
});
