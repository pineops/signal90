import { describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { trainingOutbox } from "@/db/schema";
import { ValidationError } from "@/domain/errors";
import { createSettingsSender, EMAIL_PAUSED_MESSAGE } from "@/lib/email/provider";
import { createMemorySender, type OutgoingEmail } from "@/lib/email/types";

const SETTINGS = { provider: "smtp" as const, from: "no-reply@sheriff.example", smtp: { host: "smtp.test", port: 587, secure: false, user: "", passwordEnc: "" }, apiKeyEnc: "", region: "" };
const msg = (extra: Partial<OutgoingEmail> = {}): OutgoingEmail => ({ to: ["deputy@example.test"], subject: "Detail reminder", text: "t", html: "<p>t</p>", ...extra });

describe("pause outgoing email (owner decision 2026-12-06)", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("while paused only sign-in email and an admin's test go out; the rest is kept in the outbox", async () => {
    const server = createMemorySender();
    let paused = true;
    const sender = createSettingsSender(() => Promise.resolve({ ...SETTINGS, paused }), () => server);
    const outbox = async () => (await get().db.select().from(trainingOutbox)).length;
    const kept = await outbox();

    // Each send says whether it kept the message, so a caller reports what the sender did.
    expect(await sender.send(msg())).toBe("kept");
    expect(await sender.send(msg({ subject: "Your sign-in code", auth: true }))).toBeUndefined();
    expect(await sender.send(msg({ subject: "Test email", test: true }))).toBeUndefined();
    expect(server.sent.map((m) => m.subject)).toEqual(["Your sign-in code", "Test email"]);
    expect(await outbox()).toBe(kept + 1);

    paused = false;
    expect(await sender.send(msg({ subject: "After" }))).toBeUndefined();
    expect(server.sent.map((m) => m.subject)).toContain("After");
    expect(await outbox()).toBe(kept + 1);
  });

  test("an invoice that reaches the sender after email was paused fails with the reason, never kept in the outbox", async () => {
    const server = createMemorySender();
    const sender = createSettingsSender(() => Promise.resolve({ ...SETTINGS, paused: true }), () => server);
    const outbox = async () => (await get().db.select().from(trainingOutbox)).length;
    const kept = await outbox();
    const err = await sender.send(msg({ subject: "Invoice INV-1", invoice: true })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).message).toBe(EMAIL_PAUSED_MESSAGE);
    expect(server.sent).toHaveLength(0);
    expect(await outbox()).toBe(kept);
  });
});
