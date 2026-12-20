import { beforeAll, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { PDFParse } from "pdf-parse";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { assignments, invoices, jobPositions, jobs } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { detailRoster, exportRoster, rosterCsv } from "@/domain/reports/roster";
import { auditLog } from "@/db/schema";
import { agencyInstant } from "@/domain/time/agency-time";
import { billableMinutes, invoiceTotal } from "@/domain/billing/rules";
import { getSettings } from "@/domain/settings/settings";

/** Detail roster (owner, 2026-12-07): every detail in a period with who worked it, when, where, how long and the pay. */
describe("detail roster", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let a: Actor;
  let b: Actor;
  const ids: Record<string, string> = {};
  const range = { from: agencyInstant(2035, 1, 1, 0, 0), to: agencyInstant(2036, 1, 1, 0, 0) };

  async function job(state: "scheduled" | "canceled" | "requested" | "declined", o: { count?: number; vendor?: string; rate?: number; diff?: number } = {}) {
    const { job, positionId } = await fx.mkJob({ count: o.count ?? 2, vendor: o.vendor, hours: [8, 12] });
    await get().db.update(jobs).set({ state, rateCents: o.rate ?? 6000 }).where(eq(jobs.id, job.id));
    if (o.diff) await get().db.update(jobPositions).set({ rateDifferentialCents: o.diff }).where(eq(jobPositions.id, positionId));
    return { id: job.id, number: job.number, positionId };
  }
  async function signUp(j: { id: string; positionId: string }, who: Actor, status: (typeof assignments.$inferInsert)["status"]) {
    const [row] = await get().db.insert(assignments).values({ jobId: j.id, jobPositionId: j.positionId, userId: who.userId, status }).returning();
    return row;
  }

  beforeAll(async () => {
    fx = await setupFixture(get().db, "roster");
    a = await fx.person();
    b = await fx.person();
    const billed = await job("scheduled", { diff: 2500 });
    ids.billed = billed.id;
    const paid = await signUp(billed, a, "paid");
    await get().db.insert(invoices).values({ assignmentId: paid.id, vendorId: fx.vendorId, payeeUserId: a.userId, minutes: 270, rateCents: 8500, totalCents: 38250, status: "paid" });
    // Unbilled: estimate = (6000 + 2500) * 4 h.
    await signUp(billed, b, "signed_up");

    const empty = await job("scheduled", { count: 3 });
    ids.empty = empty.id;
    const canceled = await job("canceled");
    ids.canceled = canceled.id;
    ids.requested = (await job("requested")).id;
    ids.declined = (await job("declined")).id;
    const other = await job("scheduled", { vendor: fx.otherVendorId });
    ids.other = other.id;
    await signUp(other, a, "no_show");
  });

  test("every detail in the period except requested and declined, with its people, hours, pay and open spots", async () => {
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    const byId = new Map(r.details.map((d) => [d.jobId, d]));
    expect(byId.has(ids.requested)).toBe(false);
    expect(byId.has(ids.declined)).toBe(false);
    expect(byId.get(ids.canceled)?.state).toBe("canceled");

    const billed = byId.get(ids.billed)!;
    expect(billed).toMatchObject({ minutes: 240, openSpots: 0, vendorName: expect.any(String) });
    const people = new Map(billed.people.map((p) => [p.userId, p]));
    expect(people.get(a.userId)).toMatchObject({ minutes: 270, payCents: 38250, payState: "paid" });
    expect(people.get(b.userId)).toMatchObject({ minutes: 240, payCents: 34000, payState: "estimate" });

    expect(byId.get(ids.empty)).toMatchObject({ people: [], openSpots: 3 });
    expect(byId.get(ids.other)!.people[0]).toMatchObject({ payCents: 0, payState: "none", status: "no_show" });

    const starts = r.details.map((d) => d.startAt.getTime());
    expect(starts).toEqual([...starts].sort((x, y) => x - y));
    expect(r.totals).toMatchObject({ details: r.details.length, billedCents: 38250, estimateCents: 34000 });
  });

  test("filters by vendor and by period", async () => {
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, { ...range, vendorId: fx.otherVendorId }));
    expect(r.details.map((d) => d.jobId)).toEqual([ids.other]);
    const none = await fx.run((tx) => detailRoster(fx.coord, tx, { from: agencyInstant(2030, 1, 1, 0, 0), to: agencyInstant(2030, 2, 1, 0, 0) }));
    expect(none.details).toEqual([]);
  });

  test("CSV: one row per person per detail, and one row for a detail nobody worked", async () => {
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    const lines = rosterCsv(r).trim().split("\r\n");
    expect(lines[0]).toBe("Detail,Title,Vendor,Location,Date,Start,End,Detail hours,Name,Hours,Pay,Pay status,Detail status,Confidential");
    const rows = r.details.reduce((n, d) => n + Math.max(1, d.people.length), 0);
    expect(lines).toHaveLength(rows + 1);
    const empty = r.details.find((d) => d.jobId === ids.empty)!;
    expect(lines.filter((l) => l.startsWith(`${empty.number},`))).toHaveLength(1);
    expect(lines.some((l) => l.includes("382.50") && l.includes("Paid"))).toBe(true);
    expect(lines.some((l) => l.includes("340.00") && l.includes("Estimate"))).toBe(true);
  });

  test("exports as CSV and as a PDF with page numbers, each audited", async () => {
    const csv = await fx.run((tx) => exportRoster(fx.coord, tx, range, "csv"));
    expect(csv.toString("utf8").startsWith("Detail,Title,Vendor")).toBe(true);
    const pdf = await fx.run((tx) => exportRoster(fx.coord, tx, range, "pdf"));
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const audits = await get().db.select().from(auditLog).where(eq(auditLog.entityId, "detail_roster"));
    expect(audits.map((x) => (x.after as { format: string }).format).sort((x, y) => x.localeCompare(y))).toEqual(["csv", "pdf"]);
  });

  test("a confidential detail is marked in the CSV and the PDF, as on the page", async () => {
    await get().db.update(jobs).set({ confidential: true }).where(eq(jobs.id, ids.other));
    try {
      const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
      const other = r.details.find((d) => d.jobId === ids.other)!;
      const lines = rosterCsv(r).trim().split("\r\n");
      for (const line of lines.filter((l) => l.startsWith(`${other.number},`))) expect(line.endsWith(",Yes")).toBe(true);
      expect(lines.filter((l) => !l.startsWith(`${other.number},`)).slice(1).every((l) => l.endsWith(","))).toBe(true);
      const pdf = await fx.run((tx) => exportRoster(fx.coord, tx, range, "pdf"));
      const { text } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
      // The narrow Detail column wraps and hyphenates the title, so compare without line breaks or their hyphens.
      expect(text.replaceAll(/-\s*\n/g, "").replaceAll(/\s+/g, "")).toContain("(confidential)");
    } finally {
      await get().db.update(jobs).set({ confidential: false }).where(eq(jobs.id, ids.other));
    }
  });

  test("a late cancellation the deputy can still bill is estimated by the late-cancel rule; a written-off one shows no pay", async () => {
    const late = await job("scheduled", { diff: 1000 });
    const owed = await signUp(late, a, "late_canceled");
    const off = await signUp(late, b, "late_canceled");
    await get().db.update(assignments).set({ writtenOffAt: new Date() }).where(eq(assignments.id, off.id));
    const s = await fx.run((tx) => getSettings(tx));
    const minutes = s.lateCancelPayBasis === "minimum" ? s.minimumBillableMinutes : billableMinutes(240, s);
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    const people = new Map(r.details.find((d) => d.jobId === late.id)!.people.map((p) => [p.userId, p]));
    expect(people.get(owed.userId)).toMatchObject({ status: "late_canceled", minutes, payCents: invoiceTotal(minutes, 7000), payState: "estimate" });
    expect(people.get(off.userId)).toMatchObject({ payCents: 0, payState: "none" });
  });

  test("written-off work signed up by someone who left shows no estimate and adds nothing to the totals", async () => {
    const left = await job("scheduled");
    const off = await signUp(left, b, "signed_up");
    const before = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    await get().db.update(assignments).set({ writtenOffAt: new Date() }).where(eq(assignments.id, off.id));
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    expect(r.details.find((d) => d.jobId === left.id)!.people).toEqual([expect.objectContaining({ userId: b.userId, status: "signed_up", minutes: 0, payCents: 0, payState: "none" })]);
    expect(r.totals.estimateCents).toBe(before.totals.estimateCents - invoiceTotal(240, 6000));
  });

  test("a period holding more details or sign-ups than a report may is refused before any pay is worked out", async () => {
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    const signUps = r.details.reduce((n, d) => n + d.people.length, 0);
    const most = Math.max(r.details.length, signUps);
    await expect(fx.run((tx) => detailRoster(fx.coord, tx, range, most - 1))).rejects.toBeInstanceOf(ValidationError);
    await expect(fx.run((tx) => detailRoster(fx.coord, tx, range, most - 1))).rejects.toThrow(`more than ${most - 1} details or sign-ups`);
    expect((await fx.run((tx) => detailRoster(fx.coord, tx, range, most))).details).toHaveLength(r.details.length);
  });

  test("a PDF lifts the idle limit for its transaction, as drawing a long one can outlast it", async () => {
    const shown = await fx.run(async (tx) => {
      // The app's connections carry a 2-minute limit (APP_LIMITS); the test database has none, so set it here.
      await tx.execute(sql`set local idle_in_transaction_session_timeout = '2min'`);
      await exportRoster(fx.coord, tx, range, "pdf");
      return (await tx.execute(sql`show idle_in_transaction_session_timeout`)).rows[0];
    });
    expect(shown).toEqual({ idle_in_transaction_session_timeout: "0" });
  });

  test("a retired position adds no open spots, and a sign-up on it keeps its differential", async () => {
    const j = await job("scheduled", { count: 2 });
    const [active] = await get().db.select().from(jobPositions).where(eq(jobPositions.id, j.positionId));
    // A position removed in an edit, kept as history, with a sign-up still on it.
    const [retired] = await get().db
      .insert(jobPositions)
      .values({ jobId: j.id, positionTypeId: active.positionTypeId, count: 4, rateDifferentialCents: 1500, retiredAt: new Date() })
      .returning();
    await signUp({ id: j.id, positionId: retired.id }, a, "signed_up");
    const r = await fx.run((tx) => detailRoster(fx.coord, tx, range));
    const d = r.details.find((x) => x.jobId === j.id)!;
    expect(d.openSpots).toBe(1);
    expect(d.people).toEqual([expect.objectContaining({ userId: a.userId, payCents: invoiceTotal(240, 7500), payState: "estimate" })]);
  });

  test("coordinators and admins only", async () => {
    await expect(fx.run((tx) => detailRoster(a, tx, range))).rejects.toBeInstanceOf(ForbiddenError);
  });
});
