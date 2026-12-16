import { describe, expect, test } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { assignments, auditLog, jobPositions, jobs, jobTypes, positionTypes, qualifications, shiftTeams, shiftTimes, userQualifications, users, vendorLocations, vendors, vendorTypes } from "@/db/schema";
import { signUp } from "@/domain/assignments/signup";
import { offerSpot, withdrawOffer } from "@/domain/assignments/giveaway";
import { loadJobCards } from "@/domain/personnel/views";
import { setWorkSchedule } from "@/domain/planning/schedule";
import { calendarEntries, detailCards, filterOptions, getFilterPrefs, listedDay, NO_FILTERS, saveFilterPrefs, saveViewFilters } from "@/domain/calendar/calendar";
import { activeCount, filterParams, filtersFromParams, resolveFilters } from "@/app/(app)/_shared/detail-filters";
import { scheduleNoteFor } from "@/app/(app)/_personnel/filters";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { ForbiddenError } from "@/domain/errors";
import { agencyInstant } from "@/domain/time/agency-time";
import { makeUser } from "../users/helpers";
import { setupFixture, HOUR } from "../assignments/helpers";

const range = { from: agencyInstant(2035, 3, 1, 0, 0), to: agencyInstant(2035, 5, 1, 0, 0) };
const NOW = agencyInstant(2035, 2, 20, 12, 0);

describe("agency calendar", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("staff see every detail with its status, requests included; personnel never see requests or others' held details", async () => {
    const f = await setupFixture(get().db, "cal1");
    const open = await f.mkJob({ count: 2 });
    const full = await f.mkJob({ count: 1 });
    const held = await f.mkJob();
    const req = await f.mkJob();
    const canceled = await f.mkJob();
    const later = await f.mkJob();
    const p = await f.person();
    const other = await f.person();
    await f.run((tx) => signUp(p, tx, full.positionId, { warningVersion: 1 }));
    await get().db.update(jobs).set({ held: true }).where(eq(jobs.id, held.job.id));
    await get().db.update(jobs).set({ state: "requested" }).where(eq(jobs.id, req.job.id));
    await get().db.update(jobs).set({ state: "canceled" }).where(eq(jobs.id, canceled.job.id));
    await get().db.update(jobs).set({ releaseAt: agencyInstant(2035, 3, 1, 0, 0) }).where(eq(jobs.id, later.job.id));

    const staff = await f.run((tx) => calendarEntries(f.coord, tx, range, NO_FILTERS, NOW));
    const status = (id: string) => staff.entries.find((e) => e.id === id)?.status;
    expect(status(open.job.id)).toBe("open");
    expect(status(full.job.id)).toBe("filled");
    expect(status(held.job.id)).toBe("not_released");
    expect(status(req.job.id)).toBe("requested");
    expect(status(canceled.job.id)).toBe("canceled");
    expect(status(later.job.id)).toBe("not_released");

    const seen = (await f.run((tx) => calendarEntries(other, tx, range, NO_FILTERS, NOW))).entries.map((e) => e.id);
    expect(seen).toContain(open.job.id);
    expect(seen).not.toContain(req.job.id);
    expect(seen).not.toContain(held.job.id);

    const mineOnly = await f.run((tx) => calendarEntries(p, tx, range, { ...NO_FILTERS, mine: true }, NOW));
    expect(mineOnly.entries.map((e) => e.id)).toEqual([full.job.id]);
    expect(mineOnly.entries[0].mine).toBe(true);
  });

  test("filters by status, vendor, person, job number and text", async () => {
    const f = await setupFixture(get().db, "cal2");
    const a = await f.mkJob({ count: 2 });
    const b = await f.mkJob({ vendor: f.otherVendorId });
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, a.positionId, { warningVersion: 1 }));
    const ids = async (filters: Partial<typeof NO_FILTERS>) => (await f.run((tx) => calendarEntries(f.coord, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId, f.otherVendorId], ...filters }, NOW))).entries.map((e) => e.id);
    expect(await ids({ vendorIds: [f.otherVendorId] })).toEqual([b.job.id]);
    expect(await ids({ personId: p.userId })).toEqual([a.job.id]);
    expect(await ids({ jobNumber: b.job.number })).toEqual([b.job.id]);
    expect(await ids({ q: "cal2 other" })).toEqual([b.job.id]);
    expect(await ids({ statuses: ["filled"] })).toEqual([]);
  });

  test("filters by vendor type, detail type, location, a #number and the description, and keeps rows missing the field out", async () => {
    const f = await setupFixture(get().db, "calf");
    const { db } = get();
    const a = await f.mkJob();
    const b = await f.mkJob({ vendor: f.otherVendorId });
    const [vt] = await db.insert(vendorTypes).values({ name: "calf School" }).returning();
    await db.update(vendors).set({ typeId: vt.id }).where(eq(vendors.id, f.vendorId));
    const [loc] = await db.insert(vendorLocations).values({ vendorId: f.vendorId, name: "calf North lot" }).returning();
    const [otherType] = await db.insert(jobTypes).values({ name: "calf Traffic" }).returning();
    await db.update(jobs).set({ locationId: loc.id, description: "Bring a reflective vest" }).where(eq(jobs.id, a.job.id));
    await db.update(jobs).set({ typeId: otherType.id }).where(eq(jobs.id, b.job.id));
    const ids = async (filters: Partial<typeof NO_FILTERS>) =>
      (await f.run((tx) => calendarEntries(f.coord, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId, f.otherVendorId], ...filters }, NOW))).entries.map((e) => e.id);
    expect(await ids({ vendorTypeIds: [vt.id] })).toEqual([a.job.id]);
    expect(await ids({ typeIds: [otherType.id] })).toEqual([b.job.id]);
    expect(await ids({ locationIds: [loc.id] })).toEqual([a.job.id]);
    expect(await ids({ q: `#${b.job.number}` })).toEqual([b.job.id]);
    expect(await ids({ q: String(a.job.number) })).toEqual([a.job.id]);
    expect(await ids({ q: "REFLECTIVE" })).toEqual([a.job.id]);
    expect(await ids({ q: "north lot" })).toEqual([a.job.id]);
    expect(await ids({ q: "#99999999" })).toEqual([]);
  });

  test("filter choices for personnel come from what they can see", async () => {
    const f = await setupFixture(get().db, "cal3");
    await f.mkJob();
    const p = await f.person();
    const opts = await f.run((tx) => filterOptions(p, tx, range));
    // Earlier tests' vendors are visible too; the one with no details is not offered.
    expect(opts.vendors.map((v) => v.id)).toContain(f.vendorId);
    expect(opts.vendors.map((v) => v.id)).not.toContain(f.otherVendorId);
    expect(opts.statuses).not.toContain("requested");
  });

  test("filters are saved per person only; vendors are refused", async () => {
    const f = await setupFixture(get().db, "cal4");
    const p = await f.person();
    const q = await f.person();
    await f.run((tx) => saveFilterPrefs(p, tx, { mine: true, remember: true, filters: { ...NO_FILTERS, q: "parade" } }));
    expect(await f.run((tx) => getFilterPrefs(p, tx))).toEqual({ mine: true, remember: true, filters: { ...NO_FILTERS, q: "parade" }, personal: null });
    expect(await f.run((tx) => getFilterPrefs(q, tx))).toEqual({ mine: false, remember: false, filters: null, personal: null });
    // Not remembering drops the filters but keeps My details only.
    await f.run((tx) => saveFilterPrefs(p, tx, { mine: true, remember: false, filters: { ...NO_FILTERS, q: "parade" } }));
    expect(await f.run((tx) => getFilterPrefs(p, tx))).toEqual({ mine: true, remember: false, filters: null, personal: null });
    expect(await get().db.select().from(auditLog).where(eq(auditLog.action, "user.detail_filters"))).toHaveLength(2);
    const v = await makeUser(get().db, "vendor", "cal4-vendor@example.test", { vendorId: f.vendorId } as Partial<typeof users.$inferInsert>);
    await expect(f.run((tx) => calendarEntries({ ...v.actor, vendorId: f.vendorId }, tx, range, NO_FILTERS, NOW))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a person on a detail sees their own position's pay, like their job card", async () => {
    const f = await setupFixture(get().db, "cal5");
    const { job } = await f.mkJob();
    const [ic] = await get().db.insert(jobPositions).values({ jobId: job.id, positionTypeId: f.pos["Incident Commander"], count: 1, rateDifferentialCents: 2500 }).returning();
    const p = await f.person();
    const other = await f.person();
    await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: ic.id, userId: p.userId, status: "signed_up" });
    const mine = (await f.run((tx) => calendarEntries(p, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId] }, NOW))).entries.find((e) => e.id === job.id)!;
    expect(mine.pay.rateCents).toBe(9500);
    expect(mine.pay.maxRateCents).toBe(9500);
    const theirs = (await f.run((tx) => calendarEntries(other, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId] }, NOW))).entries.find((e) => e.id === job.id)!;
    expect(theirs.pay.rateCents).toBe(7000);
    expect(theirs.pay.maxRateCents).toBe(9500);
  });

  test("the personnel Details list uses the same filters: cards for what they may see, filtered", async () => {
    const f = await setupFixture(get().db, "cal6");
    const a = await f.mkJob({ count: 2 });
    const b = await f.mkJob({ vendor: f.otherVendorId });
    const req = await f.mkJob();
    await get().db.update(jobs).set({ state: "requested" }).where(eq(jobs.id, req.job.id));
    const p = await f.person();
    const on = await f.person();
    await f.run((tx) => signUp(on, tx, a.positionId, { warningVersion: 1 }));
    const ids = async (filters: Partial<typeof NO_FILTERS>) =>
      (await f.run((tx) => detailCards(p, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId, f.otherVendorId], ...filters }, NOW))).cards.map((c) => c.id);
    expect(await ids({})).toEqual([a.job.id, b.job.id]);
    expect(await ids({ personId: on.userId })).toEqual([a.job.id]);
    expect(await ids({ q: `#${b.job.number}` })).toEqual([b.job.id]);
    expect(await ids({ statuses: ["filled"] })).toEqual([]);
  });

  test("deputy-only filters: open only, this week, flexible times, workable and sort, saved per person", async () => {
    const f = await setupFixture(get().db, "cal7");
    const cheap = await f.mkJob({ count: 1 });
    const dear = await f.mkJob({ count: 1 });
    const full = await f.mkJob({ count: 1 });
    await get().db.update(jobs).set({ rateCents: 9900 }).where(eq(jobs.id, dear.job.id));
    await get().db.update(jobs).set({ flexEarliestStartAt: new Date(cheap.job.startAt.getTime() - HOUR), flexLatestEndAt: new Date(cheap.job.endAt.getTime() + HOUR) }).where(eq(jobs.id, cheap.job.id));
    const p = await f.person();
    const other = await f.person();
    await f.run((tx) => signUp(other, tx, full.positionId, { warningVersion: 1 }));
    const base = { ...NO_FILTERS, vendorIds: [f.vendorId] };
    const ids = async (filters: Partial<typeof NO_FILTERS>) => (await f.run((tx) => detailCards(p, tx, range, { ...base, ...filters }, NOW))).cards.map((c) => c.id);
    expect(await ids({ openOnly: true })).toEqual([cheap.job.id, dear.job.id]);
    expect(await ids({ flex: true })).toEqual([cheap.job.id]);
    expect(await ids({ sort: "rate" })).toEqual([dear.job.id, cheap.job.id, full.job.id]);
    // This week: none of these 2035 details is in the current week.
    expect(await ids({ week: true })).toEqual([]);
    // No schedule on file: workable keeps them all.
    expect(await ids({ workable: true })).toEqual([cheap.job.id, dear.job.id, full.job.id]);

    const saved = { ...NO_FILTERS, openOnly: true, flex: true, week: true, workable: true, sort: "total_pay" as const };
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: true, filters: saved, personal: true }));
    expect(resolveFilters({}, await f.run((tx) => getFilterPrefs(p, tx)), { personal: true, deputy: true })).toEqual(saved);
  });

  test("the Calendar and Map apply the For you filters like the List: one filter set for every view", async () => {
    const f = await setupFixture(get().db, "cal9");
    const flexOpen = await f.mkJob({ count: 1 });
    const plain = await f.mkJob({ count: 1 });
    const full = await f.mkJob({ count: 1 });
    await get().db.update(jobs).set({ flexEarliestStartAt: new Date(flexOpen.job.startAt.getTime() - HOUR), flexLatestEndAt: new Date(flexOpen.job.endAt.getTime() + HOUR) }).where(eq(jobs.id, flexOpen.job.id));
    const p = await f.person();
    const other = await f.person();
    await f.run((tx) => signUp(other, tx, full.positionId, { warningVersion: 1 }));
    const base = { ...NO_FILTERS, vendorIds: [f.vendorId] };
    const both = async (filters: Partial<typeof NO_FILTERS>) => {
      const list = (await f.run((tx) => detailCards(p, tx, range, { ...base, ...filters }, NOW))).cards.map((c) => c.id).sort((a, b) => a.localeCompare(b));
      const cal = (await f.run((tx) => calendarEntries(p, tx, range, { ...base, ...filters }, NOW))).entries.map((e) => e.id).sort((a, b) => a.localeCompare(b));
      return { list, cal };
    };
    const sorted = (...ids: string[]) => ids.toSorted((a, b) => a.localeCompare(b));
    expect(await both({ openOnly: true })).toEqual({ list: sorted(flexOpen.job.id, plain.job.id), cal: sorted(flexOpen.job.id, plain.job.id) });
    expect(await both({ flex: true })).toEqual({ list: [flexOpen.job.id], cal: [flexOpen.job.id] });
    expect(await both({ week: true })).toEqual({ list: [], cal: [] });
    expect(await both({ workable: true })).toEqual({ list: sorted(flexOpen.job.id, plain.job.id, full.job.id), cal: sorted(flexOpen.job.id, plain.job.id, full.job.id) });
  });

  test("Open spots only counts a spot its deputy offers as open, as Home and the job card do", async () => {
    const f = await setupFixture(get().db, "cal10");
    const offered = await f.mkJob({ count: 1 });
    const p = await f.person();
    const giver = await f.person();
    const a = await f.run((tx) => signUp(giver, tx, offered.positionId, { warningVersion: 1 }));
    await f.run((tx) => offerSpot(giver, tx, a.id, "Plans changed"));
    const filters = { ...NO_FILTERS, vendorIds: [f.vendorId], openOnly: true };
    const [card] = await f.run((tx) => loadJobCards(p, tx, [offered.job], NOW));
    expect(card.availability).toBe("open");
    expect((await f.run((tx) => detailCards(p, tx, range, filters, NOW))).cards.map((c) => c.id)).toEqual([offered.job.id]);
    expect((await f.run((tx) => calendarEntries(p, tx, range, filters, NOW))).entries.map((e) => e.id)).toEqual([offered.job.id]);
    // The giver still holds the spot: it is not open to them.
    expect((await f.run((tx) => detailCards(giver, tx, range, filters, NOW))).cards).toEqual([]);
  });

  describe("a spot being given away shows the detail as Open (job card rule)", () => {
    /** A detail with two spots, both signed up, and one of them offered. */
    async function givenAway(prefix: string) {
      const f = await setupFixture(get().db, prefix);
      const d = await f.mkJob({ count: 2 });
      const keeper = await f.person();
      const giver = await f.person();
      await f.run((tx) => signUp(keeper, tx, d.positionId, { warningVersion: 1 }));
      const a = await f.run((tx) => signUp(giver, tx, d.positionId, { warningVersion: 1 }));
      await f.run((tx) => offerSpot(giver, tx, a.id, "Plans changed"));
      const entry = async (viewer: Parameters<typeof calendarEntries>[0], now = NOW) =>
        (await f.run((tx) => calendarEntries(viewer, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId] }, now))).entries.find((e) => e.id === d.job.id);
      return { f, d, keeper, giver, offerId: a.id, entry };
    }

    test("a detail whose only free spot is being given away shows Open with no filter", async () => {
      const { f, d, keeper, giver, entry } = await givenAway("calgv1");
      const deputy = await f.person();
      const { actor: assistant } = await makeUser(get().db, "assistant_coordinator", "calgv1-assistant@example.test");
      for (const viewer of [deputy, f.coord, assistant, keeper, giver]) {
        expect(await entry(viewer)).toMatchObject({ status: "open", needed: 2, filled: 1 });
      }
      // The Details list and the Map read the same entries: a Status filter of Open keeps it.
      const list = await f.run((tx) => detailCards(deputy, tx, range, { ...NO_FILTERS, vendorIds: [f.vendorId], statuses: ["open"] }, NOW));
      expect(list.cards.map((c) => c.id)).toEqual([d.job.id]);
    });

    test("it shows Filled again when the giveaway is taken over", async () => {
      const { f, d, giver, offerId, entry } = await givenAway("calgv2");
      const taker = await f.person();
      await f.run((tx) => signUp(taker, tx, d.positionId, { warningVersion: 1 }));
      expect((await get().db.select().from(assignments).where(eq(assignments.id, offerId)))[0].status).toBe("canceled");
      for (const viewer of [taker, giver, f.coord]) expect(await entry(viewer)).toMatchObject({ status: "filled", filled: 2 });
    });

    test("it shows Filled again when the giveaway is withdrawn", async () => {
      const { f, giver, offerId, entry } = await givenAway("calgv3");
      await f.run((tx) => withdrawOffer(giver, tx, offerId));
      for (const viewer of [giver, f.coord]) expect(await entry(viewer)).toMatchObject({ status: "filled", filled: 2 });
    });

    test("a started detail with an open giveaway shows its started status", async () => {
      const { f, d, entry } = await givenAway("calgv4");
      const running = new Date(d.job.startAt.getTime() + HOUR);
      expect(await entry(f.coord, running)).toMatchObject({ status: "filled", filled: 2 });
      expect(await entry(await f.person(), running)).toMatchObject({ status: "filled", filled: 2 });
    });

    test("a deputy who manages the detail's vendor also sees it as Open", async () => {
      const { f, entry } = await givenAway("calgv5");
      const manager = { ...(await f.person()), managedVendorIds: [f.vendorId] };
      expect(await entry(manager)).toMatchObject({ status: "open", needed: 2, filled: 1 });
    });
  });

  test("My details only on the Details list also lists the person's canceled sign-ups with the reason", async () => {
    const f = await setupFixture(get().db, "cal8");
    const a = await f.mkJob({ count: 2 });
    const b = await f.mkJob({ count: 2 });
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, a.positionId, { warningVersion: 1 }));
    const gone = await f.run((tx) => signUp(p, tx, b.positionId, { warningVersion: 1 }));
    await get().db.update(assignments).set({ status: "removed", removalReason: "Vendor reduced the headcount" }).where(eq(assignments.id, gone.id));
    const r = await f.run((tx) => detailCards(p, tx, range, { ...NO_FILTERS, mine: true }, NOW));
    expect(r.cards.map((c) => c.id)).toEqual([a.job.id]);
    expect(r.gone.map((g) => [g.job.id, g.reason])).toEqual([[b.job.id, "Vendor reduced the headcount"]]);
  });

  // Owner decision 2026-12-10: deputies never see canceled details in Details, the Calendar or the Map, not even with a
  // Status filter; they are alerted when one of theirs is canceled. Staff still see them.
  test("canceled details never reach a deputy's lists, filters or own history", async () => {
    const f = await setupFixture(get().db, "calcx");
    const live = await f.mkJob({ count: 2 });
    const gone = await f.mkJob({ count: 2 });
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, live.positionId, { warningVersion: 1 }));
    await f.run((tx) => signUp(p, tx, gone.positionId, { warningVersion: 1 }));
    await get().db.update(jobs).set({ state: "canceled", cancelReason: "Vendor closed for weather" }).where(eq(jobs.id, gone.job.id));

    for (const filters of [NO_FILTERS, { ...NO_FILTERS, mine: true }, { ...NO_FILTERS, statuses: ["canceled" as const] }]) {
      const cal = await f.run((tx) => calendarEntries(p, tx, range, filters, NOW));
      expect(cal.entries.map((e) => e.id)).not.toContain(gone.job.id);
      const list = await f.run((tx) => detailCards(p, tx, range, filters, NOW));
      expect(list.cards.map((c) => c.id)).not.toContain(gone.job.id);
      expect(list.gone.map((g) => g.job.id)).not.toContain(gone.job.id);
    }
    expect((await f.run((tx) => filterOptions(p, tx, range))).statuses).not.toContain("canceled");
    // A filter saved with Canceled before this change, which the panel no longer offers to untick, reads without it,
    // so the deputy gets their details instead of an empty list.
    await get().db.update(users).set({ detailFilters: { mine: false, remember: true, filters: { ...NO_FILTERS, statuses: ["canceled"] } } }).where(eq(users.id, p.userId));
    expect((await f.run((tx) => getFilterPrefs(p, tx))).filters?.statuses).toEqual([]);
    const old = await f.run((tx) => calendarEntries(p, tx, range, { ...NO_FILTERS, statuses: ["canceled"] }, NOW));
    expect(old.entries.map((e) => e.id)).toContain(live.job.id);

    const staff = await f.run((tx) => calendarEntries(f.coord, tx, range, NO_FILTERS, NOW));
    expect(staff.entries.find((e) => e.id === gone.job.id)?.status).toBe("canceled");
  });

  // Owner answer 2026-12-10: a vendor manager still sees their own vendor's canceled details in Details; other vendors'
  // canceled details stay hidden from them.
  test("a vendor manager still sees their own vendor's canceled details, and only those", async () => {
    const f = await setupFixture(get().db, "calcm");
    const own = await f.mkJob();
    const other = await f.mkJob({ vendor: f.otherVendorId });
    await get().db.update(jobs).set({ state: "canceled", cancelReason: "Closed" }).where(inArray(jobs.id, [own.job.id, other.job.id]));
    const manager = { ...(await f.person()), managedVendorIds: [f.vendorId] };

    const list = await f.run((tx) => detailCards(manager, tx, range, NO_FILTERS, NOW));
    expect(list.cards.map((c) => c.id)).toContain(own.job.id);
    expect(list.cards.map((c) => c.id)).not.toContain(other.job.id);
    const cal = await f.run((tx) => calendarEntries(manager, tx, range, { ...NO_FILTERS, statuses: ["canceled"] }, NOW));
    expect(cal.entries.map((e) => e.id)).toEqual([own.job.id]);
    expect((await f.run((tx) => filterOptions(manager, tx, range))).statuses).toContain("canceled");
  });

  test("each view counts and saves only the filters it shows", async () => {
    const f = await setupFixture(get().db, "calx");
    const p = await f.person();
    // On /jobs the deputy remembers a search and two deputy-only filters.
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: true, filters: { ...NO_FILTERS, q: "parade", openOnly: true, sort: "rate" }, personal: true }));
    let prefs = await f.run((tx) => getFilterPrefs(p, tx));
    // The Calendar shows the search but not the deputy-only filters, and does not count them.
    const onCalendar = resolveFilters({}, prefs, { personal: false, deputy: true });
    expect(onCalendar).toEqual({ ...NO_FILTERS, q: "parade" });
    expect(activeCount(onCalendar, false)).toBe(1);
    const onJobs = resolveFilters({}, prefs, { personal: true, deputy: true });
    expect(onJobs).toEqual({ ...NO_FILTERS, q: "parade", openOnly: true, sort: "rate" });
    expect(activeCount(onJobs, true)).toBe(3);
    // Saving on the Calendar changes the search and leaves the deputy-only filters as they were.
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: true, filters: { ...NO_FILTERS, q: "fair" }, personal: false }));
    prefs = await f.run((tx) => getFilterPrefs(p, tx));
    expect(resolveFilters({}, prefs, { personal: true, deputy: true })).toEqual({ ...NO_FILTERS, q: "fair", openOnly: true, sort: "rate" });
    // Turning Remember off on the Calendar keeps them too; Reset on /jobs clears them.
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: false, filters: NO_FILTERS, personal: false }));
    prefs = await f.run((tx) => getFilterPrefs(p, tx));
    expect(resolveFilters({}, prefs, { personal: true, deputy: true })).toEqual({ ...NO_FILTERS, openOnly: true, sort: "rate" });
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: false, filters: NO_FILTERS, personal: true }));
    prefs = await f.run((tx) => getFilterPrefs(p, tx));
    expect(resolveFilters({}, prefs, { personal: true, deputy: true })).toEqual(NO_FILTERS);
  });

  test("Only details I'm eligible for keeps details with a live position the person's rank and flags fit, the detail's overrides included", async () => {
    const f = await setupFixture(get().db, "elg1");
    const { db } = get();
    const [k9] = await db.select().from(qualifications).where(eq(qualifications.name, "K9"));
    // A Deputy Sheriff position: a CSO does not fit it.
    const deputyOnly = await f.mkJob();
    const cso = await f.mkJob();
    await db.update(jobPositions).set({ positionTypeId: f.pos.CSO }).where(eq(jobPositions.id, cso.positionId));
    // The detail's own override admits a CSO to its Deputy Sheriff position.
    const widened = await f.mkJob();
    await db.update(jobPositions).set({ eligibleRankIdsOverride: [f.rank.CSO, f.rank["Deputy Sheriff"]] }).where(eq(jobPositions.id, widened.positionId));
    // A CSO position whose override requires the K9 flag.
    const flagged = await f.mkJob();
    await db.update(jobPositions).set({ positionTypeId: f.pos.CSO, requiredQualificationIdsOverride: [k9.id] }).where(eq(jobPositions.id, flagged.positionId));
    // Its CSO position was removed (retired); the Deputy Sheriff one stays.
    const retired = await f.mkJob();
    await db.insert(jobPositions).values({ jobId: retired.job.id, positionTypeId: f.pos.CSO, count: 1, retiredAt: new Date() });
    // Two live positions, Deputy Sheriff and CSO: the CSO one fits, so the detail stays.
    const mixed = await f.mkJob();
    await db.insert(jobPositions).values({ jobId: mixed.job.id, positionTypeId: f.pos.CSO, count: 1 });
    // No schedule and no calendar on file: the box works on eligibility alone.
    const p = await f.person("CSO");
    const base = { ...NO_FILTERS, vendorIds: [f.vendorId] };
    const list = async (workable: boolean) => f.run((tx) => detailCards(p, tx, range, { ...base, workable }, NOW));
    const cal = async (workable: boolean) => (await f.run((tx) => calendarEntries(p, tx, range, { ...base, workable }, NOW))).entries.map((e) => e.id);

    const every = [deputyOnly, cso, widened, flagged, retired, mixed].map((j) => j.job.id);
    expect((await list(false)).cards.map((c) => c.id)).toEqual(every);
    expect(await cal(false)).toEqual(every);
    const ticked = await list(true);
    expect(ticked.cards.map((c) => c.id)).toEqual([cso.job.id, widened.job.id, mixed.job.id]);
    expect(ticked.hiddenNotEligible).toBe(3);
    expect(await cal(true)).toEqual([cso.job.id, widened.job.id, mixed.job.id]);

    // A revoked flag does not count; a held one admits the detail that requires it.
    await db.insert(userQualifications).values({ userId: p.userId, qualificationId: k9.id, revokedAt: new Date() });
    expect(await cal(true)).toEqual([cso.job.id, widened.job.id, mixed.job.id]);
    await db.insert(userQualifications).values({ userId: p.userId, qualificationId: k9.id });
    expect((await list(true)).cards.map((c) => c.id)).toEqual([cso.job.id, widened.job.id, flagged.job.id, mixed.job.id]);
    expect(await cal(true)).toEqual([cso.job.id, widened.job.id, flagged.job.id, mixed.job.id]);
  });

  test("Only details I'm eligible for keeps the schedule check, and a Flexible shift leaves that check as it was", async () => {
    const f = await setupFixture(get().db, "elg2");
    const { db } = get();
    const a = await f.mkJob();
    const b = await f.mkJob();
    const base = { ...NO_FILTERS, vendorIds: [f.vendorId], workable: true };
    const shown = async (who: Awaited<ReturnType<typeof f.person>>) => ({
      list: (await f.run((tx) => detailCards(who, tx, range, base, NOW))).cards.map((c) => c.id),
      cal: (await f.run((tx) => calendarEntries(who, tx, range, base, NOW))).entries.map((e) => e.id),
    });
    // Every day 4 PM to 6 PM: it overlaps these 5 PM to 11 PM details.
    const busyEveryDay = { kind: "weekly" as const, weekdays: [0, 1, 2, 3, 4, 5, 6], shiftStart: "16:00", shiftEnd: "18:00", bufferMinutes: 0 };
    const busy = await f.person();
    await f.run((tx) => setWorkSchedule(busy, tx, busyEveryDay));
    expect(await shown(busy)).toEqual({ list: [], cal: [] });

    const [flexTeam] = await db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true));
    const [flexTime] = await db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true));
    const flexible = await f.person();
    await db.update(users).set({ shiftTeamId: flexTeam.id, shiftTimeId: flexTime.id }).where(eq(users.id, flexible.userId));
    expect(await shown(flexible)).toEqual({ list: [a.job.id, b.job.id], cal: [a.job.id, b.job.id] });
    await f.run((tx) => setWorkSchedule(flexible, tx, busyEveryDay));
    expect(await shown(flexible)).toEqual({ list: [], cal: [] });
  });

  test("Position type keeps details with a live position of a ticked type, on the list, map and calendar, for staff too", async () => {
    const f = await setupFixture(get().db, "ptyp");
    const { db } = get();
    const deputy = await f.mkJob();
    const cso = await f.mkJob();
    await db.update(jobPositions).set({ positionTypeId: f.pos.CSO }).where(eq(jobPositions.id, cso.positionId));
    // A retired CSO position does not count.
    const retired = await f.mkJob();
    await db.insert(jobPositions).values({ jobId: retired.job.id, positionTypeId: f.pos.CSO, count: 1, retiredAt: new Date() });
    const [inactive] = await db.insert(positionTypes).values({ name: "ptyp Old post", eligibleRankIds: [f.rank["Deputy Sheriff"]], active: false }).returning();
    const p = await f.person();
    for (const who of [p, f.coord]) {
      const base = { ...NO_FILTERS, vendorIds: [f.vendorId] };
      // The List and the Map both read detailCards; the Calendar reads calendarEntries.
      const list = async (positionTypeIds: string[]) => (await f.run((tx) => detailCards(who, tx, range, { ...base, positionTypeIds }, NOW, { keepStarted: true }))).cards.map((c) => c.id);
      const cal = async (positionTypeIds: string[]) => (await f.run((tx) => calendarEntries(who, tx, range, { ...base, positionTypeIds }, NOW))).entries.map((e) => e.id);
      expect(await list([f.pos.CSO])).toEqual([cso.job.id]);
      expect(await cal([f.pos.CSO])).toEqual([cso.job.id]);
      expect(await list([f.pos["Deputy Sheriff"]])).toEqual([deputy.job.id, retired.job.id]);
      expect(await cal([f.pos["Deputy Sheriff"], f.pos.CSO])).toEqual([deputy.job.id, cso.job.id, retired.job.id]);
      expect(await list([])).toEqual([deputy.job.id, cso.job.id, retired.job.id]);
      // The choices are the active position types.
      const options = await f.run((tx) => filterOptions(who, tx, range));
      expect(options.positionTypes.map((t) => t.id)).toEqual(expect.arrayContaining([f.pos.CSO, f.pos["Deputy Sheriff"]]));
      expect(options.positionTypes.map((t) => t.id)).not.toContain(inactive.id);
    }
  });

  test("Position type travels in the address, counts as a filter and is saved; an old saved workable choice still means the eligibility box", async () => {
    const f = await setupFixture(get().db, "ptys");
    const { db } = get();
    const fromUrl = filtersFromParams({ ptype: `${f.pos.CSO},${f.pos.Posse}` });
    expect(fromUrl.positionTypeIds).toEqual([f.pos.CSO, f.pos.Posse]);
    expect(filterParams(fromUrl).get("ptype")).toBe(`${f.pos.CSO},${f.pos.Posse}`);
    expect(activeCount({ ...NO_FILTERS, positionTypeIds: [f.pos.CSO] }, false)).toBe(1);

    const p = await f.person();
    await f.run((tx) => saveViewFilters(p, tx, { mine: false, remember: true, filters: { ...NO_FILTERS, positionTypeIds: [f.pos.CSO] }, personal: false }));
    expect(resolveFilters({}, await f.run((tx) => getFilterPrefs(p, tx)), { personal: false, deputy: true })).toEqual({ ...NO_FILTERS, positionTypeIds: [f.pos.CSO] });

    // Filters saved before Position type existed: none picked, and their "workable" is the eligibility box.
    const old = { vendorIds: [], vendorTypeIds: [], typeIds: [], locationIds: [], statuses: [], personId: null, jobNumber: null, q: "fair", mine: false, openOnly: false, week: false, flex: false, workable: false, sort: "date" };
    await db
      .update(users)
      .set({ detailFilters: { mine: false, remember: true, filters: old, personal: { openOnly: false, week: false, flex: false, workable: true, sort: "date" } } })
      .where(eq(users.id, p.userId));
    expect(resolveFilters({}, await f.run((tx) => getFilterPrefs(p, tx)), { personal: true, deputy: true })).toEqual({ ...NO_FILTERS, q: "fair", workable: true });
  });

  test("the eligibility box's hint says what it uses", () => {
    expect(scheduleNoteFor(null, false, true)).toBe("Uses your rank and flags. Add your schedule in Profile to check it too.");
    expect(scheduleNoteFor({ active: true, kind: "weekly", bufferMinutes: 15 }, true, true)).toBe("Uses your rank and flags, your weekly schedule, your calendar, 15 min buffer");
    expect(scheduleNoteFor({ active: false, kind: "weekly", bufferMinutes: 0 }, true, true)).toBe("Uses your rank and flags, your calendar");
    // No rank on file: no position fits, and the hint says so.
    expect(scheduleNoteFor(null, false, false)).toBe("You have no rank on file, so no detail fits. Ask a coordinator to set it.");
    expect(scheduleNoteFor({ active: true, kind: "weekly", bufferMinutes: 0 }, true, false)).toBe("You have no rank on file, so no detail fits. Ask a coordinator to set it.");
  });

  test("Only details I'm eligible for is for people who act as a deputy: a coordinator's saved or linked choice is ignored, an assistant coordinator keeps it", async () => {
    const f = await setupFixture(get().db, "elgr");
    const { db } = get();
    const a = await f.mkJob();
    const b = await f.mkJob();
    await db.update(jobPositions).set({ positionTypeId: f.pos.CSO }).where(eq(jobPositions.id, b.positionId));
    const personal = { openOnly: false, week: false, flex: false, workable: true, sort: "date" };
    const saveWorkable = (userId: string) => db.update(users).set({ detailFilters: { mine: false, remember: false, filters: null, personal } }).where(eq(users.id, userId));

    // A coordinator (no rank) with workable saved, or in the link: it resolves to off and every detail shows.
    await saveWorkable(f.coord.userId);
    const coordPrefs = await f.run((tx) => getFilterPrefs(f.coord, tx));
    const coordView = { personal: true, deputy: actsAsDeputyOnOwnRecord(f.coord.role) };
    expect(resolveFilters({}, coordPrefs, coordView).workable).toBe(false);
    expect(resolveFilters({ workable: "1", vendor: f.vendorId }, coordPrefs, coordView).workable).toBe(false);
    const coordFilters = { ...resolveFilters({}, coordPrefs, coordView), vendorIds: [f.vendorId] };
    expect((await f.run((tx) => detailCards(f.coord, tx, range, coordFilters, NOW, { keepStarted: true }))).cards.map((c) => c.id)).toEqual([a.job.id, b.job.id]);
    expect((await f.run((tx) => calendarEntries(f.coord, tx, range, coordFilters, NOW))).entries.map((e) => e.id)).toEqual([a.job.id, b.job.id]);

    // An assistant coordinator (a CSO) keeps the box: their saved choice applies and hides the Deputy Sheriff detail.
    const { actor: assistant } = await makeUser(db, "assistant_coordinator", "elgr-assistant@example.test", { rankId: f.rank.CSO });
    await saveWorkable(assistant.userId);
    const assistantView = { personal: true, deputy: actsAsDeputyOnOwnRecord(assistant.role) };
    const assistantFilters = resolveFilters({}, await f.run((tx) => getFilterPrefs(assistant, tx)), assistantView);
    expect(assistantFilters.workable).toBe(true);
    expect((await f.run((tx) => detailCards(assistant, tx, range, { ...assistantFilters, vendorIds: [f.vendorId] }, NOW))).cards.map((c) => c.id)).toEqual([b.job.id]);
  });
});

describe("details still running after agency midnight", () => {
  const get = useTestDb();
  useEmailQueue(get);

  /** A detail with the given span, with `on` signed up while it was still ahead. */
  async function detailAt(f: Awaited<ReturnType<typeof setupFixture>>, startAt: Date, endAt: Date, on?: Awaited<ReturnType<typeof f.person>>) {
    const d = await f.mkJob({ count: 2 });
    if (on) await f.run((tx) => signUp(on, tx, d.positionId, { warningVersion: 1 }));
    await get().db.update(jobs).set({ startAt, endAt }).where(eq(jobs.id, d.job.id));
    return d.job.id;
  }
  const DAY = 86_400_000;

  test("at 1 AM, today's lists include a detail that started at 10 PM and runs to 2 AM, and leave out one that ended", async () => {
    const f = await setupFixture(get().db, "night");
    const deputy = await f.person();
    const other = await f.person();
    const running = await detailAt(f, agencyInstant(2035, 6, 9, 22, 0), agencyInstant(2035, 6, 10, 2, 0), deputy);
    // Ended at 00:30, before now: never listed.
    await detailAt(f, agencyInstant(2035, 6, 9, 20, 0), agencyInstant(2035, 6, 10, 0, 30), deputy);
    const now = agencyInstant(2035, 6, 10, 1, 0);
    const midnight = agencyInstant(2035, 6, 10, 0, 0);
    const today = { from: midnight, to: new Date(midnight.getTime() + 60 * DAY), runningAt: now };

    // The calendar's list and today's day view start at agency midnight.
    const staff = (await f.run((tx) => calendarEntries(f.coord, tx, today, NO_FILTERS, now))).entries;
    expect(staff.map((e) => e.id)).toEqual([running]);
    expect(staff[0].status).not.toBe("past");
    expect(listedDay(staff[0].startAt, today.from)).toBe("2035-06-10");
    // The coordinator Details list starts now.
    const upcoming = { from: now, to: new Date(now.getTime() + 730 * DAY), runningAt: now };
    expect((await f.run((tx) => calendarEntries(f.coord, tx, upcoming, NO_FILTERS, now))).entries.map((e) => e.id)).toEqual([running]);
    // The deputy's Details list: their own running detail is listed; to anyone else it has started and is left out.
    const list = { from: now, to: new Date(now.getTime() + 120 * DAY), runningAt: now };
    expect((await f.run((tx) => detailCards(deputy, tx, list, NO_FILTERS, now))).cards.map((c) => c.id)).toEqual([running]);
    expect((await f.run((tx) => detailCards(other, tx, list, NO_FILTERS, now))).cards.map((c) => c.id)).toEqual([]);
    // Without runningAt (the month grid, by start day) nothing changes: the detail stays on the day it started.
    const grid = { from: midnight, to: new Date(midnight.getTime() + 35 * DAY) };
    expect((await f.run((tx) => calendarEntries(f.coord, tx, grid, NO_FILTERS, now))).entries).toEqual([]);
  });

  test("across both DST changes, a detail running past midnight stays on today's list until it ends", async () => {
    const f = await setupFixture(get().db, "dst");
    // Fall back (2035-11-04): 01:00 to 02:00 happens twice. 22:00 CDT to 02:00 CST is five hours.
    const fall = await detailAt(f, agencyInstant(2035, 11, 3, 22, 0), agencyInstant(2035, 11, 4, 2, 0));
    // Spring forward (2035-03-11): 02:00 to 03:00 is skipped.
    const spring = await detailAt(f, agencyInstant(2035, 3, 10, 22, 0), agencyInstant(2035, 3, 11, 4, 0));
    const ids = async (y: number, m: number, d: number, now: Date) => {
      const midnight = agencyInstant(y, m, d, 0, 0);
      const r = { from: midnight, to: new Date(midnight.getTime() + 60 * DAY), runningAt: now };
      const entries = (await f.run((tx) => calendarEntries(f.coord, tx, r, NO_FILTERS, now))).entries;
      return entries.map((e) => `${e.id}@${listedDay(e.startAt, r.from)}`);
    };
    const firstOneThirty = agencyInstant(2035, 11, 4, 1, 30);
    const secondOneThirty = new Date(firstOneThirty.getTime() + 3_600_000);
    expect(await ids(2035, 11, 4, firstOneThirty)).toEqual([`${fall}@2035-11-04`]);
    expect(await ids(2035, 11, 4, secondOneThirty)).toEqual([`${fall}@2035-11-04`]);
    expect(await ids(2035, 11, 4, agencyInstant(2035, 11, 4, 2, 0))).toEqual([]);
    expect(await ids(2035, 3, 11, agencyInstant(2035, 3, 11, 1, 30))).toEqual([`${spring}@2035-03-11`]);
    expect(await ids(2035, 3, 11, agencyInstant(2035, 3, 11, 3, 30))).toEqual([`${spring}@2035-03-11`]);
    expect(await ids(2035, 3, 11, agencyInstant(2035, 3, 11, 4, 0))).toEqual([]);
  });
});
