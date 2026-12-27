import { createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, test } from "vitest";
import { microsoftSender, microsoftToken, type FetchLike } from "@/lib/email/adapters";
import { emailConfigProblem, emailRoute, senderFromSettings } from "@/lib/email/provider";
import { encryptSecret } from "@/lib/crypto/secrets";
import type { OutgoingEmail } from "@/lib/email/types";

const APP = { tenantId: "11111111-2222-3333-4444-555555555555", clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", clientSecret: "made~up~secret" };
const FROM = '"Sheriff" <mailer@sheriff.example>';
const msg: OutgoingEmail = { to: ["ap@vendor.example"], subject: "Hello", text: "plain", html: "<p>html</p>" };

/** Microsoft's token endpoint: a new token each time it is asked. */
function tokens(answer?: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl: FetchLike = (url, init) => {
    calls.push({ url, init: init ?? {} });
    return Promise.resolve(answer?.() ?? Response.json({ token_type: "Bearer", expires_in: 3599, access_token: `token-${calls.length}` }));
  };
  return { calls, impl };
}

let server: Server | undefined;
afterEach(() => {
  server?.close();
});

/** An SMTP server that takes XOAUTH2 sign-ins and answers each with what `accept` says of its decoded value. */
async function smtp(accept: (auth: string) => boolean = () => true) {
  const auths: string[] = [];
  let delivered = 0;
  server = createServer((socket: Socket) => {
    let data = false;
    socket.write("220 test ESMTP\r\n");
    socket.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split("\r\n")) {
        if (data) {
          if (line === ".") {
            data = false;
            delivered++;
            socket.write("250 queued\r\n");
          }
        } else if (line.startsWith("EHLO")) socket.write("250-test\r\n250 AUTH LOGIN XOAUTH2\r\n");
        else if (line.startsWith("AUTH XOAUTH2 ")) {
          auths.push(Buffer.from(line.slice(13), "base64").toString("utf8"));
          socket.write(accept(auths.at(-1)!) ? "235 ok\r\n" : "535 5.7.3 Authentication unsuccessful\r\n");
        } else if (line === "DATA") {
          data = true;
          socket.write("354 go\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else if (line) socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { auths, delivered: () => delivered, at: { host: "127.0.0.1", port: (server.address() as { port: number }).port, secure: false } };
}

describe("Microsoft 365 email with an app registration (owner decision 2026-12-26)", () => {
  test("asks Microsoft for a token as the app, for Exchange Online only, and gives up on a request that hangs", async () => {
    const t = tokens();
    const { accessToken, expires } = await microsoftToken(APP, t.impl);
    expect(accessToken).toBe("token-1");
    // Stops being used five minutes before it ends.
    expect(expires - Date.now()).toBeGreaterThan(54 * 60_000);
    expect(expires - Date.now()).toBeLessThan(55 * 60_000);
    expect(t.calls[0].url).toBe(`https://login.microsoftonline.com/${APP.tenantId}/oauth2/v2.0/token`);
    expect(t.calls[0].init.method).toBe("POST");
    expect(Object.fromEntries(t.calls[0].init.body as URLSearchParams)).toEqual({
      grant_type: "client_credentials",
      client_id: APP.clientId,
      client_secret: APP.clientSecret,
      scope: "https://outlook.office365.com/.default",
    });
    expect(t.calls[0].init.signal).toBeInstanceOf(AbortSignal);
    // The body holds the secret, so it never follows a redirect.
    expect(t.calls[0].init.redirect).toBe("error");
  });

  test("a server that cannot reach Microsoft's sign-in address says which address", async () => {
    await expect(microsoftToken(APP, () => Promise.reject(new TypeError("fetch failed")))).rejects.toThrow(/^Could not reach Microsoft 365's sign-in address, login\.microsoftonline\.com\.$/);
  });

  test("a refused token gives Microsoft's reason on one line, without its trace lines", async () => {
    const refused = tokens(() => Response.json({ error: "invalid_client", error_description: "AADSTS7000222: The provided client secret keys are expired.\r\nTrace ID: 1234\r\nCorrelation ID: 5678" }, { status: 401 }));
    await expect(microsoftToken(APP, refused.impl)).rejects.toThrow(/^Microsoft 365 refused the app's sign-in: AADSTS7000222: The provided client secret keys are expired\.$/);
    const page = tokens(() => new Response("<html>", { status: 503 }));
    await expect(microsoftToken(APP, page.impl)).rejects.toThrow("Microsoft 365 refused the app's sign-in: HTTP 503");
    const empty = tokens(() => Response.json({}));
    await expect(microsoftToken(APP, empty.impl)).rejects.toThrow("Microsoft 365 refused the app's sign-in: HTTP 200");
  });

  test("signs in as the From address with the token, and one token serves every send until it ends", async () => {
    const t = tokens();
    const s = await smtp();
    const sender = microsoftSender(FROM, APP, t.impl, s.at);
    await sender.send(msg);
    await sender.send(msg);
    expect(s.auths).toEqual(Array(2).fill("user=mailer@sheriff.example\u0001auth=Bearer token-1\u0001\u0001"));
    expect(t.calls).toHaveLength(1);
    expect(s.delivered()).toBe(2);
  });

  test("a token Microsoft has ended is replaced on the next send", async () => {
    // Nothing is left of it once the five minutes are taken off.
    const t = tokens(() => Response.json({ expires_in: 300, access_token: "short" }));
    const s = await smtp();
    const sender = microsoftSender(FROM, APP, t.impl, s.at);
    await sender.send(msg);
    await sender.send(msg);
    expect(t.calls).toHaveLength(2);
  });

  test("a mailbox the app may not use says what IT has to check, and nothing is sent", async () => {
    const s = await smtp(() => false);
    await expect(microsoftSender(FROM, APP, tokens().impl, s.at).send(msg)).rejects.toThrow(
      "Microsoft 365 did not let the app send as mailer@sheriff.example. Ask IT to check the app's SMTP.SendAsApp permission, its access to that mailbox and the mailbox's Authenticated SMTP setting. (535 5.7.3 Authentication unsuccessful)",
    );
    expect(s.delivered()).toBe(0);
  });

  test("after a refused sign-in the next send asks for a new token, so a permission IT just added counts at once", async () => {
    const t = tokens();
    const s = await smtp((auth) => auth.includes("token-2"));
    const sender = microsoftSender(FROM, APP, t.impl, s.at);
    await expect(sender.send(msg)).rejects.toThrow("Ask IT to check");
    await sender.send(msg);
    expect(s.delivered()).toBe(1);
  });

  test("a refused token reaches the caller as it is", async () => {
    const refused = tokens(() => Response.json({ error_description: "AADSTS700016: Application not found." }, { status: 400 }));
    const s = await smtp();
    await expect(microsoftSender(FROM, APP, refused.impl, s.at).send(msg)).rejects.toThrow(/^Microsoft 365 refused the app's sign-in: AADSTS700016: Application not found\.$/);
  });

  describe("settings", () => {
    const base = { provider: "microsoft365" as const, from: "mailer@sheriff.example", smtp: { host: "", port: 587, secure: false, user: "", passwordEnc: "" }, apiKeyEnc: "", region: "" };
    const microsoft = { tenantId: APP.tenantId, clientId: APP.clientId, clientSecretEnc: encryptSecret(APP.clientSecret, "email.microsoftSecret"), secretExpiresOn: "2028-12-01" };

    test("mail waits until the tenant, the app and its secret are all set", () => {
      expect(emailConfigProblem({ ...base, microsoft })).toBeNull();
      for (const missing of [undefined, { ...microsoft, tenantId: "" }, { ...microsoft, clientId: "" }, { ...microsoft, clientSecretEnc: "" }]) {
        expect(emailConfigProblem({ ...base, microsoft: missing })).toMatchObject({ code: "microsoft_incomplete", what: "the Microsoft 365 tenant ID, client ID and client secret" });
      }
      // The date is the agency's own reminder: Microsoft decides whether the secret still works.
      expect(emailConfigProblem({ ...base, microsoft: { ...microsoft, secretExpiresOn: "2020-01-01" } })).toBeNull();
    });

    test("the saved settings build a sender, and messages about email name it", () => {
      expect(senderFromSettings({ ...base, microsoft })).toHaveProperty("send");
      expect(emailRoute(base)).toBe("Microsoft 365");
      expect(emailRoute({ ...base, provider: "smtp", smtp: { ...base.smtp, host: "smtp.agency.example" } })).toBe("the email server smtp.agency.example");
      expect(emailRoute({ ...base, provider: "postmark" })).toBe("the postmark provider");
    });
  });
});
