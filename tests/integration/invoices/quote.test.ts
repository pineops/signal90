import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import PDFDocument from "pdfkit";
import { PDFParse } from "pdf-parse";
import { call, bearer, sessionToken, useApiDb } from "../api/helpers";
import { setupFixture, HOUR, MIN } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { approveCurrentW9 } from "../w9/helpers";
import { assignments, auditLog, jobPositions, jobs, positionTypes, users, vendors, vendorUsers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { createApiKey } from "@/domain/api-keys/api-keys";
import { billAssignment } from "@/domain/billing/bill";
import { jobAdmin } from "@/domain/coordinator/views";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { buildInvoicePdfData } from "@/domain/invoices/invoices";
import { buildQuote } from "@/domain/invoices/quote";
import { updateSettings } from "@/domain/settings/settings";
import { W9S_OFF } from "@/domain/w9/in-use";
import { recordW9Received } from "@/domain/w9/received";
import { uploadW9 } from "@/domain/w9/w9";
import { GET as quoteRoute } from "@/app/api/v1/jobs/[id]/quote/route";

/** Before every 2035 test detail; the details run 17:00 to 23:00 agency time. */
const BEFORE = new Date("2035-01-01T00:00:00Z");
const AFTER = new Date("2036-01-01T00:00:00Z");

/** A real one-page PDF standing in for a W-9 (no taxpayer data). */
const w9Pdf = () =>
  new Promise<Buffer>((resolve) => {
    const doc = new PDFDocument({ size: "LETTER" });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.text("Test W-9");
    doc.end();
  });

describe("quotes for a detail before it happens", () => {
  const get = useApiDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    fx = await setupFixture(db, "quote");
    admin = (await makeUser(db, "admin", "quote-admin@example.test")).actor;
  });

  beforeEach(async () => {
    await get().db.transaction((tx) => updateSettings(admin, tx, { minimumBillableMinutes: 240, hourRoundingMinutes: 15, invoiceReviewMode: "all", billingReplyToEmail: "billing@sheriff.example", w9Enabled: true }));
  });

  /** A deputy with a mailing address (or none) and no W-9 unless the test adds one. */
  async function deputy(name: string, address: string | null = "1 Main St\nTown, TX 75001") {
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await get().db.update(users).set({ name, mailingAddress: address }).where(eq(users.id, p.userId));
    return p;
  }

  async function signUp(jobId: string, positionId: string, who: Actor, o: { status?: "signed_up" | "backup" | "pending_short"; planned?: [Date, Date] } = {}) {
    const [a] = await get()
      .db.insert(assignments)
      .values({ jobId, jobPositionId: positionId, userId: who.userId, status: o.status ?? "signed_up", plannedStartAt: o.planned?.[0], plannedEndAt: o.planned?.[1], backupPosition: o.status === "backup" ? 1 : null })
      .returning();
    return a;
  }

  const quote = (actor: Actor, jobId: string, includeW9s = false, now = BEFORE) => get().db.transaction((tx) => buildQuote(actor, tx, jobId, { includeW9s, now }));

  test("each deputy's quote matches the invoice billed later for the same hours", async () => {
    const { job, positionId } = await fx.mkJob({ count: 3 });
    await get().db.update(jobPositions).set({ rateDifferentialCents: 500 }).where(eq(jobPositions.id, positionId));
    const short = await deputy("Avery Short");
    const full = await deputy("Blake Full");
    // Two hours ten minutes: rounded up to the quarter hour, then raised to the four-hour minimum.
    const shortTimes: [Date, Date] = [new Date(job.startAt.getTime() + HOUR), new Date(job.startAt.getTime() + 3 * HOUR + 10 * MIN)];
    const aShort = await signUp(job.id, positionId, short, { planned: shortTimes });
    const aFull = await signUp(job.id, positionId, full);

    const q = await quote(fx.coord, job.id);
    expect(q.deputies.map((d) => d.page.payee.name)).toEqual(["Avery Short", "Blake Full"]);
    expect(q.deputies.map((d) => d.page.minutes)).toEqual([240, 360]);
    expect(q.deputies[0].page.rateCents).toBe(job.rateCents + 500);
    // The third spot is still open: six hours at the position's rate, in the total with the two deputies.
    expect(q.vacant).toEqual([{ position: "Deputy Sheriff", totalCents: 6 * (job.rateCents + 500) }]);
    expect(q.totalCents).toBe(q.deputies[0].page.totalCents + q.deputies[1].page.totalCents + q.vacant[0].totalCents);

    const billed = [
      { a: aShort, who: short, times: shortTimes },
      { a: aFull, who: full, times: [job.startAt, job.endAt] as [Date, Date] },
    ];
    for (const [i, b] of billed.entries()) {
      const { invoice } = await get().db.transaction((tx) => billAssignment(b.who, tx, b.a.id, { startAt: b.times[0], endAt: b.times[1], attachW9: false }, AFTER));
      const inv = await get().db.transaction((tx) => buildInvoicePdfData(tx, invoice.id));
      const quoted = q.deputies[i].page;
      // A quote never carries the W-9 address note; the invoice has it (off by default).
      expect({ ...quoted, number: inv.number, issuedAt: inv.issuedAt, agency: inv.agency, w9AddressNote: inv.w9AddressNote }).toEqual(inv);
      expect(quoted.number).toBe(`Quote for detail #${job.number}`);
    }
  });

  test("a deputy's planned times change their amount; a backup or an unconfirmed shorter request leaves its spot vacant", async () => {
    const { job, positionId } = await fx.mkJob({ count: 3, hours: [12, 22] });
    const planned = await deputy("Casey Planned");
    const whole = await deputy("Drew Whole");
    await signUp(job.id, positionId, planned, { planned: [job.startAt, new Date(job.startAt.getTime() + 6 * HOUR)] });
    await signUp(job.id, positionId, whole);
    await signUp(job.id, positionId, await deputy("Emery Backup"), { status: "backup" });
    await signUp(job.id, positionId, await deputy("Finley Pending"), { status: "pending_short", planned: [job.startAt, new Date(job.startAt.getTime() + 5 * HOUR)] });

    const q = await quote(fx.coord, job.id);
    expect(q.deputies.map((d) => [d.page.payee.name, d.page.minutes])).toEqual([
      ["Casey Planned", 360],
      ["Drew Whole", 600],
    ]);
    expect(q.deputies[0].page.totalCents).toBeLessThan(q.deputies[1].page.totalCents);
    expect(q.vacant).toEqual([{ position: "Deputy Sheriff", totalCents: q.deputies[1].page.totalCents }]);
  });

  test("the total covers every position: one vacant line per open spot, at its own position's rate and the vendor's minimum (owner decision 2026-12-27)", async () => {
    const { db } = get();
    // Two hours, so the four-hour minimum applies to a vacant spot as it does to a deputy.
    const { job, positionId } = await fx.mkJob({ count: 11, hours: [18, 20] });
    const [sergeant] = await db.insert(positionTypes).values({ name: "Quote Site Lead" }).returning();
    await db.insert(jobPositions).values({ jobId: job.id, positionTypeId: sergeant.id, count: 1, rateDifferentialCents: 1000 });
    // A position taken off the detail keeps its history only.
    await db.insert(jobPositions).values({ jobId: job.id, positionTypeId: sergeant.id, count: 5, retiredAt: new Date() });
    for (let i = 0; i < 7; i++) await signUp(job.id, positionId, await deputy(`Rowan Seven ${i}`));

    const q = await quote(fx.coord, job.id);
    expect(q.deputies).toHaveLength(7);
    expect(q.vacant).toEqual([
      ...Array.from({ length: 4 }, () => ({ position: "Deputy Sheriff", totalCents: 4 * job.rateCents })),
      { position: "Quote Site Lead", totalCents: 4 * (job.rateCents + 1000) },
    ]);
    expect(q.totalCents).toBe(11 * 4 * job.rateCents + 4 * (job.rateCents + 1000));
    // The same figure Manage this detail shows as the vendor total when full.
    const { vendorTotalCents } = await db.transaction((tx) => jobAdmin(fx.coord, tx, job.id));
    expect(q.totalCents).toBe(vendorTotalCents);
    const [print] = await db.select().from(auditLog).where(and(eq(auditLog.action, "invoice.quote"), eq(auditLog.entityId, job.id)));
    expect(print.after).toMatchObject({ deputies: 7, vacant: 5, totalCents: q.totalCents });
  });

  test.each([
    // Five hours ten minutes, rounded up to the quarter hour.
    { name: "rounding", length: 310, vendorMinimum: null, jobMinimum: null, minutes: 315 },
    { name: "the vendor's minimum", length: 130, vendorMinimum: 300, jobMinimum: null, minutes: 300 },
    { name: "the detail's own minimum", length: 130, vendorMinimum: 300, jobMinimum: 180, minutes: 180 },
  ])("a vacant line is what a deputy who fills the spot bills for the whole detail: $name", async ({ length, vendorMinimum, jobMinimum, minutes }) => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const endAt = new Date(job.startAt.getTime() + length * MIN);
    await db.update(jobs).set({ endAt, minimumBillableMinutes: jobMinimum }).where(eq(jobs.id, job.id));
    await db.update(vendors).set({ minimumBillableMinutes: vendorMinimum }).where(eq(vendors.id, fx.vendorId));
    try {
      const [line] = (await quote(fx.coord, job.id)).vacant;
      expect(line.totalCents).toBe(Math.round((minutes * job.rateCents) / 60));
      const who = await deputy(`Uma Filled ${length}`);
      const a = await signUp(job.id, positionId, who);
      const { invoice } = await db.transaction((tx) => billAssignment(who, tx, a.id, { startAt: job.startAt, endAt, attachW9: false }, AFTER));
      expect(line.totalCents).toBe((await db.transaction((tx) => buildInvoicePdfData(tx, invoice.id))).totalCents);
    } finally {
      await db.update(vendors).set({ minimumBillableMinutes: null }).where(eq(vendors.id, fx.vendorId));
    }
  });

  test("a deputy added past a position's count leaves no vacant line; one who already billed holds their spot", async () => {
    const { job, positionId } = await fx.mkJob({ count: 2 });
    const billed = await signUp(job.id, positionId, await deputy("Sage Billed"));
    await signUp(job.id, positionId, await deputy("Sage Working"));
    await get().db.update(assignments).set({ status: "billed" }).where(eq(assignments.id, billed.id));
    const q = await quote(fx.coord, job.id);
    expect(q.deputies.map((d) => d.page.payee.name)).toEqual(["Sage Working"]);
    expect(q.vacant).toEqual([]);

    await signUp(job.id, positionId, await deputy("Sage Extra"));
    expect((await quote(fx.coord, job.id)).vacant).toEqual([]);
  });

  test("a detail changed while its quote is built is quoted as it was, never half old and half new", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const q = await db.transaction(async (tx) => {
      const client = (tx as unknown as { session: { client: { query: (...args: unknown[]) => Promise<unknown> } } }).session.client;
      const query = client.query.bind(client);
      let changed = false;
      // The detail has been read; a coordinator's edit commits before its positions are.
      client.query = async (...args) => {
        if (!changed && JSON.stringify(args[0]).includes("job_positions")) {
          changed = true;
          await db.transaction(async (edit) => {
            await edit.update(jobs).set({ rateCents: job.rateCents + 1000 }).where(eq(jobs.id, job.id));
            await edit.update(jobPositions).set({ count: 2 }).where(eq(jobPositions.id, positionId));
          });
        }
        return query(...args);
      };
      try {
        return await buildQuote(fx.coord, tx, job.id, { includeW9s: false, now: BEFORE });
      } finally {
        client.query = query;
        expect(changed).toBe(true);
      }
    });
    expect(q.totalCents).toBe(6 * job.rateCents);
    expect((await quote(fx.coord, job.id)).totalCents).toBe(2 * 6 * (job.rateCents + 1000));
  });

  test("a detail nobody has signed up for is quoted, all vacant; with everyone billed there is nothing left to quote", async () => {
    const { job, positionId } = await fx.mkJob({ count: 2 });
    const q = await quote(fx.coord, job.id, true);
    expect(q.deputies).toEqual([]);
    expect(q.vacant).toHaveLength(2);
    expect(q.totalCents).toBe(2 * 6 * job.rateCents);
    expect(q.cover.job.number).toBe(job.number);
    expect(q.cover.vendor.name).toBe("quote Vendor");

    for (const name of ["Terry Billed", "Tatum Billed"]) {
      const a = await signUp(job.id, positionId, await deputy(name));
      await get().db.update(assignments).set({ status: "billed" }).where(eq(assignments.id, a.id));
    }
    await expect(quote(fx.coord, job.id)).rejects.toThrow("Everyone on this detail has billed.");
  });

  test("a held detail can be quoted; a canceled, requested or ended one cannot", async () => {
    const { job, positionId } = await fx.mkJob();
    await signUp(job.id, positionId, await deputy("Gray Held"));
    await get().db.update(jobs).set({ held: true, releaseAt: new Date("2099-01-01") }).where(eq(jobs.id, job.id));
    expect((await quote(fx.coord, job.id)).deputies).toHaveLength(1);

    await expect(quote(fx.coord, job.id, false, job.endAt)).rejects.toThrow("This detail has ended.");
    await get().db.update(jobs).set({ state: "canceled" }).where(eq(jobs.id, job.id));
    await expect(quote(fx.coord, job.id)).rejects.toThrow(RuleViolation);
    await expect(quote(fx.coord, job.id)).rejects.toThrow("canceled");
    await get().db.update(jobs).set({ state: "requested" }).where(eq(jobs.id, job.id));
    await expect(quote(fx.coord, job.id)).rejects.toThrow(RuleViolation);
  });

  test("a deputy with no mailing address is quoted, and a confidential detail is named without saying it is confidential", async () => {
    const { job, positionId } = await fx.mkJob();
    await signUp(job.id, positionId, await deputy("Harper Nowhere", null));
    await get().db.update(jobs).set({ confidential: true }).where(eq(jobs.id, job.id));
    const [d] = (await quote(fx.coord, job.id)).deputies;
    expect(d.page.payee.mailingAddress).toBe("");
    expect(d.page.job.title).toBe(job.title);
    expect(JSON.stringify(d.page)).not.toContain("onfidential");
  });

  test("deputies and vendors are refused", async () => {
    const { job, positionId } = await fx.mkJob();
    const worker = await deputy("Indy Worker");
    await signUp(job.id, positionId, worker);
    const vendor: Actor = { userId: worker.userId, role: "vendor", rankId: null, vendorId: fx.vendorId };
    await expect(quote(worker, job.id)).rejects.toThrow(ForbiddenError);
    await expect(quote(vendor, job.id)).rejects.toThrow(ForbiddenError);
    expect(await get().db.select().from(auditLog).where(and(eq(auditLog.action, "invoice.quote"), eq(auditLog.entityId, job.id)))).toHaveLength(0);
  });

  test("W-9s only when asked, only when the agency uses them, and only approved ones; every read audited", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 3 });
    const approved = await deputy("Jordan Approved");
    const pending = await deputy("Kai Pending");
    const none = await deputy("Logan None");
    const body = await w9Pdf();
    await db.transaction((tx) => uploadW9(approved, tx, body, "w9.pdf"));
    await approveCurrentW9(db, approved.userId);
    await db.transaction((tx) => uploadW9(pending, tx, body, "w9.pdf"));
    for (const p of [approved, pending, none]) await signUp(job.id, positionId, p);
    const w9Reads = async () => (await db.select().from(auditLog).where(and(eq(auditLog.action, "w9.read"), sql`${auditLog.after}->>'jobId' = ${job.id}`))).length;

    const plain = await quote(fx.coord, job.id);
    expect(plain.deputies.map((d) => [d.w9, d.w9Note])).toEqual([[null, null], [null, null], [null, null]]);
    expect(await w9Reads()).toBe(0);

    const withW9s = await quote(admin, job.id, true);
    expect(withW9s.deputies.map((d) => [d.page.payee.name, d.w9 ? "W-9" : d.w9Note])).toEqual([
      ["Jordan Approved", "W-9"],
      ["Kai Pending", "No W-9 on file"],
      ["Logan None", "No W-9 on file"],
    ]);
    expect(withW9s.deputies[0].w9?.equals(body)).toBe(true);
    expect(await w9Reads()).toBe(1);

    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: false }));
    await expect(quote(fx.coord, job.id, true)).rejects.toThrow(ValidationError);
    await expect(quote(fx.coord, job.id, true)).rejects.toThrow(W9S_OFF);
    expect(await w9Reads()).toBe(1);

    const prints = await db.select().from(auditLog).where(and(eq(auditLog.action, "invoice.quote"), eq(auditLog.entityId, job.id))).orderBy(auditLog.at);
    expect(prints.map((p) => [p.actorUserId, (p.after as { includeW9s: boolean }).includeW9s, (p.after as { w9sRead: number }).w9sRead])).toEqual([
      [fx.coord.userId, false, 0],
      [admin.userId, true, 1],
    ]);
  });

  test("kept outside Signal 90, asking for W-9s adds no W-9 pages and reads nothing", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 2 });
    const onFile = await deputy("Morgan Onfile");
    const none = await deputy("Nico Nofile");
    for (const p of [onFile, none]) await signUp(job.id, positionId, p);
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage: "outside", w9Email: "w9@example.test" }));
    try {
      await db.transaction((tx) => recordW9Received(admin, tx, onFile.userId, "2026-12-01", new Date("2026-12-02T12:00:00Z")));
      const q = await quote(admin, job.id, true);
      expect(q.deputies.map((d) => [d.page.payee.name, d.w9, d.w9Note])).toEqual([
        ["Morgan Onfile", null, null],
        ["Nico Nofile", null, null],
      ]);
      const reads = await db.select().from(auditLog).where(and(eq(auditLog.action, "w9.read"), sql`${auditLog.after}->>'jobId' = ${job.id}`));
      expect(reads).toHaveLength(0);
    } finally {
      await db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "app", w9Email: "" }));
    }
  });

  test("a real W-9 uploaded before the switch adds no W-9 page and no read once kept outside", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const p = await deputy("Parker Uploaded");
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage: "app", w9Email: "" }));
    const body = await w9Pdf();
    await db.transaction((tx) => uploadW9(p, tx, body, "w9.pdf"));
    await approveCurrentW9(db, p.userId);
    await signUp(job.id, positionId, p);
    const reads = async () => (await db.select().from(auditLog).where(and(eq(auditLog.action, "w9.read"), sql`${auditLog.after}->>'jobId' = ${job.id}`))).length;
    expect((await quote(admin, job.id, true)).deputies[0].w9).not.toBeNull();
    expect(await reads()).toBe(1);
    await db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "outside", w9Email: "w9@example.test" }));
    try {
      const q = await quote(admin, job.id, true);
      expect(q.deputies.map((d) => [d.w9, d.w9Note])).toEqual([[null, null]]);
      expect(await reads()).toBe(1);
    } finally {
      await db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "app", w9Email: "" }));
    }
  });

  test("back in Uploaded mode, a W-9 recorded as received is on file but has no page to add", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const p = await deputy("Quinn Received");
    await signUp(job.id, positionId, p);
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage: "outside", w9Email: "w9@example.test" }));
    try {
      await db.transaction((tx) => recordW9Received(admin, tx, p.userId, "2026-12-01", new Date("2026-12-02T12:00:00Z")));
    } finally {
      await db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "app", w9Email: "" }));
    }
    const q = await quote(admin, job.id, true);
    expect(q.deputies.map((d) => [d.w9, d.w9Note])).toEqual([[null, "W-9 on file with the agency, not attached"]]);
  });

  describe("the quote PDF route", () => {
    let jobId: string;
    const tokens: Record<string, string> = {};

    beforeAll(async () => {
      const { db } = get();
      await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true }));
      const { job, positionId } = await fx.mkJob({ count: 2 });
      jobId = job.id;
      const worker = await deputy("Morgan Route");
      const withW9 = await deputy("Noel Route");
      await db.transaction(async (tx) => uploadW9(withW9, tx, await w9Pdf(), "w9.pdf"));
      await approveCurrentW9(db, withW9.userId);
      await signUp(job.id, positionId, worker);
      await signUp(job.id, positionId, withW9);
      tokens.coord = await sessionToken(db, fx.coord.userId);
      tokens.deputy = await sessionToken(db, worker.userId);
      const v = await makeUser(db, "vendor", "quote-vendor@example.test");
      await db.insert(vendorUsers).values({ userId: v.row.id, vendorId: fx.vendorId });
      tokens.vendor = await sessionToken(db, v.row.id);
    });

    const fetchQuote = (who: string, w9 = false) =>
      call(quoteRoute, `/api/v1/jobs/${jobId}/quote${w9 ? "?w9=1" : ""}`, { headers: bearer(tokens[who]), params: { id: jobId } });

    test("a coordinator gets the PDF: a cover, a page per deputy, and with w9=1 the W-9 after its deputy", async () => {
      const plain = await fetchQuote("coord");
      expect(plain.status).toBe(200);
      expect(plain.headers.get("content-type")).toBe("application/pdf");
      const bytes = Buffer.from(await plain.arrayBuffer());
      expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
      const parser = new PDFParse({ data: new Uint8Array(bytes) });
      const r = await parser.getText();
      await parser.destroy();
      expect(r.total).toBe(3);
      expect(r.text).toContain("Quote, prepared");
      expect(r.text).not.toContain("No W-9 on file");

      const withW9s = await fetchQuote("coord", true);
      expect(withW9s.status).toBe(200);
      const p2 = new PDFParse({ data: new Uint8Array(await withW9s.arrayBuffer()) });
      const r2 = await p2.getText();
      await p2.destroy();
      expect(r2.total).toBe(4);
      expect(r2.text).toContain("No W-9 on file");
    });

    test("an API key needs the w9 scope only to include W-9s", async () => {
      const key = async (scopes: Array<"read" | "w9">) => (await get().db.transaction((tx) => createApiKey(admin, tx, { name: `Quote ${scopes.join("+")}`, scopes }))).key;
      tokens.readKey = await key(["read"]);
      tokens.w9Key = await key(["read", "w9"]);
      expect((await fetchQuote("readKey")).status).toBe(200);
      expect((await fetchQuote("readKey", true)).status).toBe(403);
      expect((await fetchQuote("w9Key", true)).status).toBe(200);
    });

    test("a detail nobody has signed up for downloads as the cover alone", async () => {
      const { job } = await fx.mkJob({ count: 2 });
      const res = await call(quoteRoute, `/api/v1/jobs/${job.id}/quote`, { headers: bearer(tokens.coord), params: { id: job.id } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toContain(`Quote - Detail ${job.number}.pdf`);
      const parser = new PDFParse({ data: new Uint8Array(await res.arrayBuffer()) });
      const r = await parser.getText();
      await parser.destroy();
      expect(r.total).toBe(1);
      expect(r.text.match(/Vacant, Deputy Sheriff/g)).toHaveLength(2);
    });

    test("a deputy and a vendor get not found", async () => {
      expect((await fetchQuote("deputy")).status).toBe(404);
      expect((await fetchQuote("vendor")).status).toBe(404);
      expect((await fetchQuote("vendor", true)).status).toBe(404);
    });
  });
});
