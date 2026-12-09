import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "../api/helpers";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { formatInvoiceNumber, invoicePdfPath } from "@/domain/links";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { GET as pdfRoute } from "@/app/api/v1/invoices/[id]/pdf/route";

/**
 * The invoice PDF opens by the invoice's number (ED-000004) as well as its id. Numbers can be guessed, so someone
 * else's number answers as one that does not exist.
 */
describe("invoice PDF by number", () => {
  const get = useApiDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let payee: Actor;
  let other: Actor;
  let inv: { id: string; number: number };

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-pdfnum-"));
    fx = await setupFixture(db, "pdfn");
    const admin = (await makeUser(db, "admin", "pdfn-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
        invoiceSendSchedule: "weekly",
      }),
    );
    payee = await fx.person("Deputy Sheriff", { w9: false });
    other = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ name: "Lane Number", mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, payee.userId));
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: payee.userId, status: "signed_up" }).returning();
    inv = (await db.transaction((tx) => billAssignment(payee, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, agencyInstant(2035, 12, 31, 9, 0)))).invoice;
  });

  const pdf = async (who: Actor, ref: string) => {
    const headers = bearer(await sessionToken(get().db, who.userId));
    return call(pdfRoute, `/api/v1/invoices/${encodeURIComponent(ref)}/pdf`, { headers, params: { id: ref } });
  };

  test("the payee gets it by its number and by its id", async () => {
    const number = formatInvoiceNumber("ED-", inv.number);
    expect(invoicePdfPath(number)).toBe(`/api/v1/invoices/${number}/pdf`);
    for (const ref of [inv.id, number]) {
      const res = await pdf(payee, ref);
      expect(res.status, ref).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/pdf");
      expect(res.headers.get("content-disposition")).toContain(`${number}.pdf`);
    }
  });

  test("another deputy gets not found for its number, the same answer as for a number nobody has", async () => {
    const theirs = await pdf(other, formatInvoiceNumber("ED-", inv.number));
    const nobody = await pdf(other, "ED-999999");
    expect(theirs.status).toBe(404);
    expect(nobody.status).toBe(404);
    expect(await theirs.json()).toEqual(await nobody.json());
    expect((await pdf(payee, "ED-999999")).status).toBe(404);
  });

  test("a broken percent escape is not found", async () => {
    expect((await pdf(payee, "%")).status).toBe(404);
  });
});
