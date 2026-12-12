import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { messages, notificationPrefs, notifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ackTracking } from "@/domain/messages/acknowledgements";
import { sendMessage } from "@/domain/messages/messages";
import { messageDirectory } from "@/domain/personnel/views";
import { mayReview } from "@/domain/ops-plans/ops-plans";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { updateSettings } from "@/domain/settings/settings";

describe("an assistant coordinator messages as staff", () => {
  const get = useTestDb();
  const { drainNotifications: drain } = useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let assistant: Actor;
  const mail = createMemorySender();
  const run = <T>(fn: (tx: Parameters<Parameters<ReturnType<typeof get>["db"]["transaction"]>[0]>[0]) => Promise<T>) => get().db.transaction(fn);

  beforeAll(async () => {
    setEmailSender(mail);
    f = await setupFixture(get().db, "am");
    admin = (await makeUser(get().db, "admin", "am-admin@example.test")).actor;
    assistant = (await makeUser(get().db, "assistant_coordinator", "am-asst@example.test")).actor;
  });

  test("an assistant's message to everyone goes out while deputies may not message everyone", async () => {
    await run((tx) => updateSettings(admin, tx, { personnelCanMessageAll: false }));
    const deputy = await f.person();
    await expect(run((tx) => sendMessage(deputy, tx, { audiences: [{ kind: "all" }], subject: "Hi", body: "Hi" }))).rejects.toBeDefined();
    await expect(run((tx) => sendMessage(assistant, tx, { audiences: [{ kind: "all" }], subject: "Hi", body: "Hi" }))).resolves.toBeDefined();
  });

  test("an assistant's message is mandatory: it ignores a recipient's message.received choice", async () => {
    await drain();
    mail.clear();
    const off = await f.person();
    await get().db.insert(notificationPrefs).values({ userId: off.userId, type: "message.received", email: false, push: false });
    const m = await run((tx) => sendMessage(assistant, tx, { audiences: [{ kind: "users", userIds: [off.userId] }], subject: "Mandatory", body: "Be there." }));
    const rows = await get().db.select().from(notifications).where(eq(notifications.link, `/messages/${m.id}`));
    expect(rows).toHaveLength(1);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].text).toContain("Be there.");
  });

  test("an assistant requires and tracks acknowledgement", async () => {
    const a = await f.person();
    const m = await run((tx) => sendMessage(assistant, tx, { audiences: [{ kind: "users", userIds: [a.userId] }], subject: "Policy", body: "Read it.", ack: {} }));
    const [row] = await get().db.select().from(messages).where(eq(messages.id, m.id));
    expect(row.requiresAck).toBe(true);
    const t = await run((tx) => ackTracking(assistant, tx, m.id));
    expect(t).toBeTruthy();
  });

  // Owner decision 2026-12-11: coordinators and admins track any message; an assistant only one they sent or received.
  test("an assistant tracks only a message they sent or received; an admin tracks any", async () => {
    const a = await f.person();
    const other = (await makeUser(get().db, "assistant_coordinator", "am-asst2@example.test")).actor;
    const m = await run((tx) => sendMessage(admin, tx, { audiences: [{ kind: "users", userIds: [a.userId, assistant.userId] }], subject: "Roll call", body: "Reply.", ack: {} }));
    await expect(run((tx) => ackTracking(other, tx, m.id))).rejects.toThrow("Message not found.");
    await expect(run((tx) => ackTracking(assistant, tx, m.id))).resolves.toMatchObject({ total: 2 });
    await expect(run((tx) => ackTracking(admin, tx, m.id))).resolves.toMatchObject({ total: 2 });
    const mine = await run((tx) => sendMessage(other, tx, { audiences: [{ kind: "users", userIds: [a.userId] }], subject: "Mine", body: "Read.", ack: {} }));
    await expect(run((tx) => ackTracking(other, tx, mine.id))).resolves.toMatchObject({ total: 1 });
    await expect(run((tx) => ackTracking(f.coord, tx, mine.id))).resolves.toMatchObject({ total: 1 });
  });

  test("an assistant chosen as ops plan reviewer may review", () => {
    expect(mayReview(assistant, [assistant.userId], "someone", "ic")).toBe(true);
    expect(mayReview(assistant, [], "someone", "ic")).toBe(false);
  });

  test("the message directory lists assistant coordinators", async () => {
    const dir = await run((tx) => messageDirectory(f.coord, tx));
    expect(dir.map((d) => d.id)).toContain(assistant.userId);
  });
});
