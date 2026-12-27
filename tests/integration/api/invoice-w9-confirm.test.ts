import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { bearer, call, useApiDb } from "./helpers";
import { makeUser } from "../users/helpers";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { approveCurrentW9 } from "../w9/helpers";
import { assignments, invoices, users, vendors } from "@/db/schema";
import { createApiKey } from "@/domain/api-keys/api-keys";
import { billAssignment } from "@/domain/billing/bill";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { uploadW9 } from "@/domain/w9/w9";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { POST as approve } from "@/app/api/v1/invoices/[id]/approve/route";
import { POST as send } from "@/app/api/v1/invoices/[id]/send/route";
import { POST as resend } from "@/app/api/v1/invoices/[id]/resend/route";
import { POST as edit } from "@/app/api/v1/invoices/[id]/edit/route";

/** Owner decision 2026-12-26: the API asks for the same confirmation as "Send with the W-9" on screen. */
describe("a W-9 goes with an API send only when the call says so", () => {
  const get = useApiDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let token: string;

  beforeAll(async () => {
    const { db } = get();
    Object.assign(process.env, { STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "extra-duty-w9-api-")) });
    f = await setupFixture(db, "w9-api");
    const admin = (await makeUser(db, "admin", "w9-api-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, f.vendorId));
    await db.transaction((tx) =>
      updateSettings(admin, tx, { email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } }, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "all" }),
    );
    token = (await db.transaction((tx) => createApiKey(admin, tx, { name: "W-9 sends", scopes: ["write"] }))).key;
    setEmailSender(mail);
  });

  /** A detail billed with the W-9 ticked (unless `attachW9` is false), held for review; the payee's uploaded W-9 is approved. */
  const held = async (attachW9 = true) => {
    const { db } = get();
    const p = await f.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    await db.transaction((tx) => uploadW9(p, tx, Buffer.from(`%PDF-1.4\n${"w9 form body ".repeat(20)}`), "w9.pdf"));
    await approveCurrentW9(db, p.userId);
    const { job, positionId } = await f.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    return (await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9 }, agencyInstant(2035, 12, 31, 9, 0)))).invoice;
  };
  const post = (handler: typeof approve, action: string, id: string, body?: unknown) =>
    call(handler, `/api/v1/invoices/${id}/${action}`, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), params: { id } });
  const row = async (id: string) => (await get().db.select().from(invoices).where(eq(invoices.id, id)))[0];

  /** Refused without the confirmation, changing nothing; sent, with the W-9, once the call confirms. */
  async function asksFirst(handler: typeof approve, action: string, id: string, body: Record<string, unknown> | undefined) {
    await drain();
    mail.clear();
    const before = await row(id);
    const refused = await post(handler, action, id, body);
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toBe('This email would carry the payee\'s W-9. To send it, repeat the call with "confirmW9": true.');
    expect(await row(id)).toEqual(before);
    await drain();
    expect(mail.sent).toHaveLength(0);
    const sent = await post(handler, action, id, { ...body, confirmW9: true });
    expect(sent.status, await sent.clone().text()).toBe(200);
    await drain();
    expect(mail.sent.filter((m) => m.attachments?.length === 2)).toHaveLength(1);
  }

  test("approve, edit, resend and send each ask for confirmW9", async () => {
    const inv = await held();
    await asksFirst(approve, "approve", inv.id, { send: true });
    await asksFirst(edit, "edit", inv.id, { rateCents: inv.rateCents + 100, reason: "Wrong rate" });
    await asksFirst(resend, "resend", inv.id, undefined);
    const later = await held();
    expect((await post(approve, "approve", later.id, { send: false })).status).toBe(200);
    await asksFirst(send, "send", later.id, undefined);
  });

  test("a call that asks to attach the W-9 has confirmed it", async () => {
    const inv = await held(false);
    await drain();
    mail.clear();
    const res = await post(approve, "approve", inv.id, { send: true, attachW9: true });
    expect(res.status, await res.clone().text()).toBe(200);
    await drain();
    expect(mail.sent.filter((m) => m.attachments?.length === 2)).toHaveLength(1);
  });

  test("with no W-9 to send, nothing needs confirming", async () => {
    const inv = await held(false);
    expect((await post(approve, "approve", inv.id, { send: true })).status).toBe(200);
    expect((await row(inv.id)).status).toBe("sent");
  });
});
