import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import type { Actor } from "@/domain/actor";
import { getSettings } from "@/domain/settings/settings";
import type { RequestContext } from "@/domain/training/mode";
import { decryptSecret } from "@/lib/crypto/secrets";
import { runInRequest } from "@/ui/shell/request";
import { saveEmailAction, type EmailForm } from "@/app/(app)/admin/system/_system/actions";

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
