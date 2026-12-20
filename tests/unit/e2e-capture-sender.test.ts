import { beforeEach, describe, expect, test, vi } from "vitest";
import { settingsCapture } from "../e2e/capture-sender";
import type { Mail } from "../e2e/fixtures";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { EMAIL_PAUSED_MESSAGE } from "@/lib/email/provider";
import { outboxSender } from "@/lib/email/outbox";

vi.mock("@/lib/email/outbox", () => ({ keepInOutbox: () => false, outboxSender: { send: vi.fn(() => Promise.resolve()) }, guarded: vi.fn() }));

const settings = (paused: boolean) => () => Promise.resolve({ ...DEFAULT_SETTINGS.email, from: "x@sheriff.example", paused });
const msg = { to: ["a@flow.test"], subject: "Hi", text: "t", html: "h" };

describe("the settings capture", () => {
  beforeEach(() => vi.mocked(outboxSender.send).mockClear());

  test("not paused: delivered to the box with its reply-to", async () => {
    const box = { messages: [] as Mail[] };
    await settingsCapture(box, settings(false)).send({ ...msg, replyTo: "billing@sheriff.example" });
    expect(box.messages).toHaveLength(1);
    expect(box.messages[0].replyTo).toBe("billing@sheriff.example");
  });

  test("paused: an alert goes to the outbox, not the box", async () => {
    const box = { messages: [] as Mail[] };
    await settingsCapture(box, settings(true)).send(msg);
    expect(box.messages).toHaveLength(0);
    expect(outboxSender.send).toHaveBeenCalledTimes(1);
    expect(vi.mocked(outboxSender.send).mock.calls[0][0].subject).toBe("Hi");
  });

  test("paused: sign-in and test email still go out", async () => {
    const box = { messages: [] as Mail[] };
    await settingsCapture(box, settings(true)).send({ ...msg, auth: true });
    await settingsCapture(box, settings(true)).send({ ...msg, test: true });
    expect(box.messages).toHaveLength(2);
    expect(outboxSender.send).not.toHaveBeenCalled();
  });

  test("paused: an invoice fails with the pause message", async () => {
    const box = { messages: [] as Mail[] };
    await expect(settingsCapture(box, settings(true)).send({ ...msg, invoice: true })).rejects.toThrow(EMAIL_PAUSED_MESSAGE);
    expect(box.messages).toHaveLength(0);
  });
});
