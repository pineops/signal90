import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import type { Tx } from "@/db/client";
import { addressReviews, auditLog, jobTypes, jobs, vendorLocations } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { resetGeocoder } from "@/domain/vendors/geocode";
import type { DetailWire } from "@/app/(app)/coordinate/_coordinator/detail-input";

/** The detail form's saves run as `actor` in a transaction of the test database, in place of a signed-in session. */
const session = vi.hoisted(() => ({ actor: null as unknown, run: null as unknown as (fn: (tx: unknown) => Promise<unknown>) => Promise<unknown> }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: unknown) => Promise<unknown>) => session.run(fn) }));
vi.mock("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
vi.mock("@/app/(app)/_personnel/result", async () => {
  const { DomainError: Refused } = await import("@/domain/errors");
  const report = async (fn: () => Promise<unknown>) => {
    try {
      return (await fn()) ?? { ok: true };
    } catch (e) {
      if (e instanceof Refused) return { ok: false, error: e.message };
      throw e;
    }
  };
  return {
    act: (fn: (actor: unknown, tx: unknown) => Promise<unknown>) => report(() => session.run((tx) => fn(session.actor, tx))),
    actOutsideTx: (fn: (actor: unknown) => Promise<unknown>) => report(() => fn(session.actor)),
  };
});

const { createDetailsAction, editDetailAction } = await import("@/app/(app)/coordinate/_coordinator/actions");

describe("a new location from the detail forms", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let typeId: string;

  beforeAll(async () => {
    fx = await setupFixture(get().db, "nl");
    typeId = (await get().db.select().from(jobTypes).limit(1))[0].id;
    session.actor = fx.coord;
    session.run = (fn) => get().db.transaction((tx: Tx) => fn(tx));
  });

  beforeEach(() => {
    resetGeocoder({ intervalMs: 0 });
    // The map lookup finds nothing for any address.
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]", { status: 200 }))));
  });
  afterEach(() => vi.unstubAllGlobals());

  let day = 0;
  /** A form for the fixture's vendor on a date no other test uses. */
  const wire = (patch: Partial<DetailWire> = {}): { detail: DetailWire; date: string } => {
    day++;
    return {
      date: `2036-04-${String(day).padStart(2, "0")}`,
      detail: {
        vendorId: fx.vendorId,
        locationId: "",
        typeId,
        title: "Parking lot traffic",
        description: "",
        notes: "",
        startTime: "17:00",
        endTime: "21:00",
        rate: "",
        positions: [{ positionTypeId: fx.pos["Deputy Sheriff"], count: 1 }],
        opsPlanRequired: false,
        contactName: "",
        contactPhone: "",
        held: false,
        flex: null,
        safetyNotes: "",
        safetyAddresses: [],
        ...patch,
      },
    };
  };
  const create = async (patch: Partial<DetailWire>) => {
    const w = wire(patch);
    return createDetailsAction({ detail: w.detail, dates: [w.date], overrides: {} });
  };
  const locationsNamed = (name: string) => get().db.select().from(vendorLocations).where(eq(vendorLocations.name, name));
  const jobRow = async (id: string) => (await get().db.select().from(jobs).where(eq(jobs.id, id)))[0];

  test("creating a detail with a new location adds it to the vendor and uses it", async () => {
    const r = await create({ newLocation: { name: "North Field", address: "100 Example Rd, Sampleton", pin: { lat: 40.1, lng: -75.2, source: "auto" } } });
    expect(r).toMatchObject({ ok: true });
    const [loc] = await locationsNamed("North Field");
    expect(loc).toMatchObject({ vendorId: fx.vendorId, address: "100 Example Rd, Sampleton", lat: 40.1, lng: -75.2, geocodeSource: "auto", active: true });
    expect((await jobRow(r.ok ? r.value! : "")).locationId).toBe(loc.id);
  });

  test("a new location with a name only is allowed", async () => {
    const r = await create({ newLocation: { name: "Back Lot", address: "" } });
    expect(r).toMatchObject({ ok: true });
    const [loc] = await locationsNamed("Back Lot");
    expect(loc).toMatchObject({ vendorId: fx.vendorId, address: null, lat: null, lng: null });
    expect((await jobRow(r.ok ? r.value! : "")).locationId).toBe(loc.id);
  });

  test("a new location the map lookup cannot place is saved without a pin", async () => {
    const r = await create({ newLocation: { name: "Far Gate", address: "1 Nowhere Lane, Sampleton" } });
    expect(r).toMatchObject({ ok: true });
    const [loc] = await locationsNamed("Far Gate");
    expect(loc).toMatchObject({ address: "1 Nowhere Lane, Sampleton", lat: null, lng: null });
    expect((await jobRow(r.ok ? r.value! : "")).locationId).toBe(loc.id);
  });

  test("a detail that fails validation leaves no new location", async () => {
    const before = (await get().db.select().from(jobs)).length;
    const r = await create({ title: "   ", newLocation: { name: "Never Saved", address: "", pin: null } });
    expect(r).toEqual({ ok: false, error: "A title is required." });
    expect(await locationsNamed("Never Saved")).toEqual([]);
    expect(await get().db.select().from(jobs)).toHaveLength(before);
  });

  test("a new location without a name refuses the whole save", async () => {
    const before = (await get().db.select().from(jobs)).length;
    const r = await create({ newLocation: { name: "  ", address: "2 Example Rd, Sampleton" } });
    expect(r).toEqual({ ok: false, error: "Location name is required." });
    expect(await get().db.select().from(jobs)).toHaveLength(before);
  });

  test("editing a detail can add and use a new location for the detail's vendor", async () => {
    const made = await create({});
    const id = made.ok ? made.value! : "";
    const w = wire();
    // The editor never moves a detail to another vendor: the location goes to the detail's own.
    const r = await editDetailAction({ jobId: id, date: w.date, scope: "one", detail: { ...w.detail, vendorId: fx.otherVendorId, newLocation: { name: "East Gate", address: "3 Example Rd, Sampleton", pin: { lat: 40.2, lng: -75.3, source: "manual" } } } });
    expect(r).toMatchObject({ ok: true });
    const [loc] = await locationsNamed("East Gate");
    expect(loc).toMatchObject({ vendorId: fx.vendorId, lat: 40.2, lng: -75.3, geocodeSource: "manual" });
    expect((await jobRow(id)).locationId).toBe(loc.id);
  });

  test("an edit that fails validation leaves no new location", async () => {
    const made = await create({});
    const id = made.ok ? made.value! : "";
    const w = wire();
    const r = await editDetailAction({ jobId: id, date: w.date, scope: "one", detail: { ...w.detail, title: " ", newLocation: { name: "Edit Never Saved", address: "" } } });
    expect(r).toEqual({ ok: false, error: "A title is required." });
    expect(await locationsNamed("Edit Never Saved")).toEqual([]);
    expect((await jobRow(id)).locationId).toBeNull();
  });

  test("a coordinator's new location is not queued for address review", async () => {
    // No map match: a vendor's own save of this address would wait for a coordinator.
    await create({ newLocation: { name: "Side Door", address: "4 Example Rd, Sampleton" } });
    const [loc] = await locationsNamed("Side Door");
    expect(loc.lat).toBeNull();
    expect(await get().db.select().from(addressReviews).where(eq(addressReviews.locationId, loc.id))).toEqual([]);
  });

  test("a new location records vendor_location.create in the audit log", async () => {
    await create({ newLocation: { name: "Main Gate", address: "" } });
    const [loc] = await locationsNamed("Main Gate");
    const audits = await get().db.select().from(auditLog).where(eq(auditLog.entityId, loc.id));
    expect(audits.map((a) => [a.action, a.actorUserId])).toEqual([["vendor_location.create", (fx.coord as Actor).userId]]);
  });
});
