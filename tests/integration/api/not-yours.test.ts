import { beforeAll, describe, expect, test } from "vitest";
import { uuidv7 } from "uuidv7";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { assignments, paymentMethods, vendorContacts, vendorLocations } from "@/db/schema";
import { createInvoice } from "@/domain/invoices/invoices";
import { POST as bill } from "@/app/api/v1/assignments/[id]/bill/route";
import { POST as markPaid } from "@/app/api/v1/billing/invoices/[id]/mark-paid/route";
import { POST as vendorMarkPaid } from "@/app/api/v1/billing/invoices/[id]/vendor-mark-paid/route";
import { GET as timeline } from "@/app/api/v1/billing/invoices/[id]/timeline/route";
import { PATCH as changeLocation } from "@/app/api/v1/vendors/[id]/locations/[locationId]/route";
import { PUT as locationActive } from "@/app/api/v1/vendors/[id]/locations/[locationId]/active/route";
import { PATCH as changeContact } from "@/app/api/v1/vendors/[id]/contacts/[contactId]/route";
import { PUT as contactActive } from "@/app/api/v1/vendors/[id]/contacts/[contactId]/active/route";

type Handler = typeof markPaid;

/**
 * Someone else's record answers exactly as a missing one does (same 404 and body), so a caller cannot tell that an
 * id exists (audit 2026-12-21, AUD-ACC-01).
 */
describe("someone else's record reads as missing", () => {
  const get = useApiDb();
  let other: string;
  let invoiceId: string;
  let assignmentId: string;
  let methodId: string;
  let vendorId: string;
  let locationId: string;
  let contactId: string;

  beforeAll(async () => {
    const { db } = get();
    const f = await setupFixture(db, "notyours");
    const owner = await f.person();
    other = await sessionToken(db, (await f.person()).userId);
    vendorId = f.vendorId;
    const { job, positionId } = await f.mkJob();
    const [billed] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: owner.userId, status: "billed" }).returning();
    invoiceId = (await f.run((tx) => createInvoice(tx, { assignmentId: billed.id, minutes: 360, rateCents: 7000, status: "pending_review" }))).id;
    const second = await f.mkJob();
    assignmentId = (await db.insert(assignments).values({ jobId: second.job.id, jobPositionId: second.positionId, userId: owner.userId, status: "signed_up" }).returning())[0].id;
    methodId = (await db.select({ id: paymentMethods.id }).from(paymentMethods).limit(1))[0].id;
    locationId = (await db.insert(vendorLocations).values({ vendorId, name: "Front Gate" }).returning())[0].id;
    contactId = (await db.insert(vendorContacts).values({ vendorId, name: "Sam Example", phone: "305-555-0150" }).returning())[0].id;
  });

  async function answer(handler: Handler, path: string, method: string, params: Record<string, string>, body?: unknown) {
    const res = await call(handler, path, {
      method,
      headers: { ...bearer(other), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      params,
    });
    return { status: res.status, body: await res.json() };
  }

  async function expectSame(handler: Handler, method: string, path: (id: string) => string, params: (id: string) => Record<string, string>, real: string, body?: unknown) {
    const missing = uuidv7();
    const theirs = await answer(handler, path(real), method, params(real), body);
    const none = await answer(handler, path(missing), method, params(missing), body);
    expect(none.status).toBe(404);
    expect(theirs).toEqual(none);
  }

  test("another deputy's invoice timeline", async () => {
    await expectSame(timeline, "GET", (id) => `/api/v1/billing/invoices/${id}/timeline`, (id) => ({ id }), invoiceId);
  });

  test("billing another deputy's assignment", async () => {
    const body = { startAt: "2035-03-01T22:00:00Z", endAt: "2035-03-02T04:00:00Z" };
    await expectSame(bill, "POST", (id) => `/api/v1/assignments/${id}/bill`, (id) => ({ id }), assignmentId, body);
  });

  test("marking another deputy's invoice paid, as the payee or as the vendor", async () => {
    const body = { paymentMethodId: methodId, paidAt: "2035-03-05" };
    await expectSame(markPaid, "POST", (id) => `/api/v1/billing/invoices/${id}/mark-paid`, (id) => ({ id }), invoiceId, body);
    await expectSame(vendorMarkPaid, "POST", (id) => `/api/v1/billing/invoices/${id}/vendor-mark-paid`, (id) => ({ id }), invoiceId, body);
  });

  test("changing a vendor's location or site contact as a deputy", async () => {
    const loc = (id: string) => `/api/v1/vendors/${vendorId}/locations/${id}`;
    const contact = (id: string) => `/api/v1/vendors/${vendorId}/contacts/${id}`;
    await expectSame(changeLocation, "PATCH", loc, (id) => ({ id: vendorId, locationId: id }), locationId, { notes: "Try" });
    await expectSame(locationActive, "PUT", (id) => `${loc(id)}/active`, (id) => ({ id: vendorId, locationId: id }), locationId, { active: false });
    await expectSame(changeContact, "PATCH", contact, (id) => ({ id: vendorId, contactId: id }), contactId, { notes: "Try" });
    await expectSame(contactActive, "PUT", (id) => `${contact(id)}/active`, (id) => ({ id: vendorId, contactId: id }), contactId, { active: false });
  });
});
