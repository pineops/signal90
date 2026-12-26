import { asc, eq } from "drizzle-orm";
import type { Db } from "@/db/client";
import {
  assignments,
  hiddenVendors,
  jobPositions,
  jobs,
  jobSafety,
  jobSafetyAddresses,
  jobSeries,
  jobTypes,
  jobWatches,
  positionTypes,
  qualifications,
  ranks,
  spotGiveaways,
  userQualifications,
  users,
  vendorLocations,
  vendorManagers,
  vendorRestrictions,
  vendors,
  vendorTypes,
} from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { createJob, createJobInSeries, type JobInput } from "@/domain/jobs/jobs";
import { setWorkSchedule } from "@/domain/planning/schedule";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";

/**
 * A fixed data set for the Details list, Calendar and Map equivalence suite (release 0.24.0): 3 vendors, 4 places, 60
 * details over 45 days around a fixed NOW, with every kind of detail and sign-up those views treat differently.
 * Every time is fixed; nothing reads the clock. Generated ids differ from run to run, so `normalize` replaces them
 * with stable labels before anything is compared.
 */

/** Wednesday, June 13, 2035, noon agency time. The agency week (Sunday start) is June 10 to June 17. */
export const NOW = agencyInstant(2035, 6, 13, 12, 0);
/** The 45 days the details fall in: May 29 to July 12, 2035. */
export const RANGE = { from: agencyInstant(2035, 5, 29, 0, 0), to: agencyInstant(2035, 7, 13, 0, 0) };

const MIN = 60_000;
const HOUR = 3_600_000;

type VendorKey = "a" | "b" | "c";
type PlaceKey = "gate" | "hall" | "field" | "annex";
type Slot = "am" | "pm" | "eve" | "night";
type PosSpec = { type: string; count: number; ranks?: string[]; flags?: string[] };
type Spec = {
  day: number;
  slot: Slot | [number, number];
  vendor: VendorKey;
  place: PlaceKey | null;
  type: number;
  rate: number;
  title: string;
  description: string | null;
  positions: PosSpec[];
  held?: boolean;
  confidential?: boolean;
  state?: "requested" | "declined" | "canceled" | "active";
  flex?: { allowShorter: boolean };
  /** Minutes after NOW the detail releases; null never; left out: released on May 1. */
  releaseIn?: number | null;
  series?: boolean;
  safety?: "notes" | "address";
  retiredCso?: boolean;
};

const SLOTS: Record<Slot, [number, number]> = { am: [7, 11], pm: [13, 17], eve: [18, 23], night: [22, 26] };
const TITLES = ["Gate watch", "Parking patrol", "Crowd control", "Traffic post", "Event security", "Escort duty"];
const PLACES_OF: Record<VendorKey, Array<PlaceKey | null>> = { a: ["gate", "hall", null], b: ["field", null], c: ["annex", null] };

/** The plain detail at index `i`: spread over 45 days, four time slots, three vendors, places, types and rates. */
function base(i: number): Spec {
  const vendor = (["a", "b", "c"] as const)[i % 3];
  const places = PLACES_OF[vendor];
  const positions: PosSpec[] = [{ type: "Deputy Sheriff", count: 1 + (i % 3) }];
  if (i % 4 === 1) positions.push({ type: "CSO", count: 1 });
  if (i % 7 === 3) positions.push({ type: "Incident Commander", count: 1 });
  return {
    day: -15 + Math.floor((i * 45) / 60),
    slot: (["am", "pm", "eve", "night"] as const)[i % 4],
    vendor,
    place: places[Math.floor(i / 3) % places.length],
    type: Math.floor(i / 2) % 3,
    rate: 5500 + ((i * 7) % 13) * 250,
    title: TITLES[i % TITLES.length],
    description: i % 5 === 0 ? "Meet the site lead at the east gate." : null,
    positions,
  };
}

const DS = (count: number): PosSpec => ({ type: "Deputy Sheriff", count });
const CSO = (count: number): PosSpec => ({ type: "CSO", count });

/** The details with something particular about them (index: what differs from `base`). */
const SPECIAL: Record<number, Partial<Spec>> = {
  3: { positions: [DS(1), { type: "Incident Commander", count: 1 }] },
  6: { positions: [DS(1)] },
  7: { vendor: "c", place: null, state: "canceled" },
  9: { positions: [DS(1), CSO(1)] },
  12: { confidential: true, positions: [DS(1)] },
  15: { positions: [DS(2)] },
  18: { positions: [DS(2)] },
  20: { vendor: "a", place: "gate", slot: [10, 14], positions: [DS(2)] },
  21: { vendor: "b", place: "field" },
  22: { vendor: "a", place: "hall", positions: [DS(1), CSO(1)] },
  23: { vendor: "a", flex: { allowShorter: false }, positions: [DS(2)] },
  24: { vendor: "a", place: "gate", positions: [DS(2)], safety: "notes" },
  25: { vendor: "b", positions: [DS(1)] },
  26: { vendor: "b", place: "field", state: "canceled", positions: [DS(2)] },
  27: { vendor: "a", releaseIn: 5, positions: [DS(2)] },
  28: { vendor: "c", place: "annex", safety: "address", retiredCso: true },
  29: { vendor: "a", positions: [DS(2)] },
  30: { vendor: "a", held: true },
  31: { vendor: "b", flex: { allowShorter: true }, positions: [DS(2)] },
  32: { vendor: "a", positions: [DS(2)] },
  33: { vendor: "a", releaseIn: 20, positions: [{ type: "Deputy Sheriff", count: 2, ranks: ["Posse", "CSO"] }] },
  34: { vendor: "a", held: true, positions: [DS(2)] },
  35: { vendor: "b", positions: [DS(2)] },
  36: { vendor: "a", confidential: true, positions: [DS(2)] },
  37: { vendor: "b", positions: [DS(1), CSO(1)] },
  38: { vendor: "a", state: "active", positions: [DS(2)] },
  39: { vendor: "a", positions: [{ type: "CSO", count: 2, flags: ["K9"] }] },
  40: { vendor: "b", confidential: true },
  41: { vendor: "a", positions: [DS(2)] },
  42: { vendor: "b", flex: { allowShorter: false }, positions: [DS(2)] },
  43: { vendor: "c", positions: [{ type: "School Resource Deputy", count: 1 }] },
  44: { vendor: "a", state: "canceled", positions: [DS(2)] },
  45: { vendor: "b", releaseIn: 3 * 24 * 60 },
  46: { vendor: "a", place: "gate", title: "Weekly gate watch", series: true },
  47: { vendor: "c", positions: [DS(2)] },
  48: { vendor: "b", state: "declined" },
  49: { vendor: "a", place: "gate", title: "Weekly gate watch", series: true },
  50: { vendor: "a", state: "requested" },
  51: { vendor: "b", positions: [{ type: "Incident Commander", count: 1 }, { type: "Posse", count: 2 }] },
  52: { vendor: "a", place: "gate", title: "Weekly gate watch", series: true },
  53: { vendor: "c", state: "requested" },
  54: { vendor: "a", positions: [{ type: "Posse", count: 3 }] },
  55: { vendor: "a", slot: "am", flex: { allowShorter: true } },
  56: { vendor: "b", positions: [{ type: "Dispatcher", count: 1 }] },
  57: { vendor: "a", releaseIn: 3 * 24 * 60, flex: { allowShorter: false } },
  58: { vendor: "b", releaseIn: null },
  59: { vendor: "a", place: "hall" },
};

const DETAIL_COUNT = 60;

function specFor(i: number): Spec {
  const s = { ...base(i), ...SPECIAL[i] };
  // A special's vendor may differ from the base one: keep its place among that vendor's places.
  if (SPECIAL[i]?.vendor && SPECIAL[i]?.place === undefined) s.place = PLACES_OF[s.vendor][Math.floor(i / 3) % PLACES_OF[s.vendor].length];
  return s;
}

export type EquivalenceWorld = {
  db: Db;
  now: Date;
  range: { from: Date; to: Date };
  actors: { deputy: Actor; deputyNoRank: Actor; assistant: Actor; coordinator: Actor; vendorManager: Actor };
  vendors: Record<VendorKey, string>;
  vendorTypes: { venue: string; campus: string };
  places: Record<PlaceKey, string>;
  jobTypes: string[];
  pos: Record<string, string>;
  /** Detail index (0 to 59) to job id and number. */
  details: Array<{ id: string; number: number }>;
  /** The filler people who staff the details. */
  fillers: Actor[];
};

/** Generated id to stable label, filled by seedEquivalenceData. */
const labels = new Map<string, string>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The value with every generated id replaced by its stable label (detail number, user name, vendor name, position
 * label, ...), Dates as ISO strings, and undefined properties left out, so it compares equal to its JSON. An id with no
 * label throws: the output would not be stable.
 */
export function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const label = labels.get(value);
    if (label) return label;
    if (UUID.test(value)) throw new Error(`normalize: no label for id ${value}`);
    return value;
  }
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== undefined) out[k] = normalize(v);
    return out;
  }
  return value === undefined ? null : value;
}

/** Labels for every row a Details view can name. */
async function buildLabels(db: Db): Promise<void> {
  labels.clear();
  const add = (id: string, label: string) => {
    if ([...labels.values()].includes(label)) throw new Error(`Duplicate label ${label}`);
    labels.set(id, label);
  };
  for (const r of await db.select().from(users)) add(r.id, `user:${r.name}`);
  for (const r of await db.select().from(vendors)) add(r.id, `vendor:${r.name}`);
  for (const r of await db.select().from(vendorTypes)) add(r.id, `vendor-type:${r.name}`);
  for (const r of await db.select().from(vendorLocations)) add(r.id, `place:${r.name}`);
  for (const r of await db.select().from(jobTypes)) add(r.id, `type:${r.name}`);
  for (const r of await db.select().from(positionTypes)) add(r.id, `position-type:${r.name}`);
  for (const r of await db.select().from(ranks)) add(r.id, `rank:${r.name}`);
  for (const r of await db.select().from(qualifications)) add(r.id, `flag:${r.name}`);
  for (const r of await db.select().from(jobSeries)) add(r.id, `series:${r.name}`);
  const numberOf = new Map((await db.select({ id: jobs.id, number: jobs.number }).from(jobs)).map((j) => [j.id, j.number]));
  for (const [id, number] of numberOf) add(id, `detail #${number}`);
  const ptype = new Map((await db.select().from(positionTypes)).map((p) => [p.id, p.name]));
  const seen = new Map<string, number>();
  const nth = (key: string) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n;
  };
  for (const p of await db.select().from(jobPositions).orderBy(asc(jobPositions.createdAt), asc(jobPositions.id))) {
    const key = `position #${numberOf.get(p.jobId)} ${ptype.get(p.positionTypeId)}`;
    add(p.id, `${key} ${nth(key)}`);
  }
  const name = new Map((await db.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
  for (const a of await db.select().from(assignments).orderBy(asc(assignments.createdAt), asc(assignments.id))) {
    const key = `assignment #${numberOf.get(a.jobId)} ${name.get(a.userId)} ${a.status}`;
    add(a.id, `${key} ${nth(key)}`);
  }
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;

/** When the detail releases: never for a confidential one, else as the spec says. */
function releaseFor(s: Spec): Date | null {
  if (s.confidential) return null;
  if (s.releaseIn === undefined) return agencyInstant(2035, 5, 1, 9, 0);
  if (s.releaseIn === null) return null;
  return new Date(NOW.getTime() + s.releaseIn * MIN);
}

/** The create input for one spec. */
function detailInput(
  s: Spec,
  ctx: { vendorIds: Record<VendorKey, string>; places: Record<PlaceKey, string>; typeId: string; f: Fixture; flag: Record<string, string> },
): JobInput {
  const { vendorIds, places, typeId, f, flag } = ctx;
  const [sh, eh] = typeof s.slot === "string" ? SLOTS[s.slot] : s.slot;
  const startAt = agencyInstant(2035, 6, 13 + s.day, sh, 0);
  const endAt = agencyInstant(2035, 6, 13 + s.day, eh, 0);
  return {
    vendorId: vendorIds[s.vendor],
    locationId: s.place ? places[s.place] : null,
    typeId,
    title: s.title,
    description: s.description,
    notes: null,
    startAt,
    endAt,
    rateCents: s.rate,
    positions: s.positions.map((p) => ({
      positionTypeId: f.pos[p.type],
      count: p.count,
      ...(p.ranks ? { eligibleRankIdsOverride: p.ranks.map((r) => f.rank[r]) } : {}),
      ...(p.flags ? { requiredQualificationIdsOverride: p.flags.map((q) => flag[q]) } : {}),
    })),
    opsPlanRequired: false,
    opsPlanDueAt: null,
    contactName: null,
    contactPhone: null,
    held: s.held ?? false,
    flex: s.flex ? { earliestStartAt: new Date(startAt.getTime() - 2 * HOUR), latestEndAt: new Date(endAt.getTime() + 2 * HOUR), allowShorter: s.flex.allowShorter } : null,
    confidential: s.confidential ?? false,
    confidentialReason: s.confidential ? "Protected visit" : null,
  };
}

/** The rows some details carry beyond the create input: a retired position and safety notes or an address. */
async function seedExtras(db: Db, f: Fixture, s: Spec, jobId: string): Promise<void> {
  if (s.retiredCso) await db.insert(jobPositions).values({ jobId, positionTypeId: f.pos.CSO, count: 1, retiredAt: agencyInstant(2035, 6, 1, 9, 0) });
  if (s.safety === "notes") await db.insert(jobSafety).values({ jobId, notes: "Two entrances; check in at the north one." });
  if (s.safety === "address") await db.insert(jobSafetyAddresses).values({ jobId, address: "400 Hypothetical Court" });
}

export async function seedEquivalenceData(db: Db): Promise<EquivalenceWorld> {
  const f = await setupFixture(db, "eqv");
  // Recorded before the seed added vendor types: only the ones below.
  await db.delete(vendorTypes);
  const coordinator = f.coord;
  await db.update(users).set({ name: "Morgan Vale" }).where(eq(users.id, coordinator.userId));
  // Details open up to 30 minutes early by years of service (default ranges: 4 years 10 minutes, 10 years 30).
  await f.run((tx) => updateSettings(coordinator, tx, { seniorityReleaseEnabled: true }));

  // Vendors: two from the fixture, renamed, and a third. B has a minimum billable time; C has no vendor type.
  const [venue] = await db.insert(vendorTypes).values({ name: "Event Venue", sortOrder: 1 }).returning();
  const [campus] = await db.insert(vendorTypes).values({ name: "Campus", sortOrder: 2 }).returning();
  await db.insert(vendorTypes).values({ name: "Retired Type", active: false });
  await db.update(vendors).set({ name: "Brindle Hall Events", typeId: venue.id }).where(eq(vendors.id, f.vendorId));
  await db.update(vendors).set({ name: "Quillmont Campus", typeId: campus.id, minimumBillableMinutes: 300 }).where(eq(vendors.id, f.otherVendorId));
  const [c] = await db.insert(vendors).values({ name: "Vexley Arena", defaultRateCents: 6500 }).returning();
  const vendorIds: Record<VendorKey, string> = { a: f.vendorId, b: f.otherVendorId, c: c.id };

  // Places: three with an address (two with a pin); Annex Yard has neither and is made inactive once its details exist.
  const place = async (vendor: VendorKey, name: string, address: string | null, pin: [number, number] | null) =>
    (await db.insert(vendorLocations).values({ vendorId: vendorIds[vendor], name, address, lat: pin?.[0] ?? null, lng: pin?.[1] ?? null }).returning())[0].id;
  const places: Record<PlaceKey, string> = {
    gate: await place("a", "North Gate Lot", "100 Example Way", [10.5, -20.25]),
    hall: await place("a", "Thistlewood Hall", "200 Sample Road", [10.75, -20.5]),
    field: await place("b", "Marrowby Field", "300 Placeholder Lane", null),
    annex: await place("c", "Annex Yard", null, null),
  };

  const types = (await db.select().from(jobTypes).orderBy(asc(jobTypes.name))).map((t) => t.id);
  const [series] = await db.insert(jobSeries).values({ name: "Weekly gate watch" }).returning();
  const flag = Object.fromEntries((await db.select().from(qualifications)).map((q) => [q.name, q.id]));

  // The details, in index order, so their numbers are 1 to 60.
  const details: EquivalenceWorld["details"] = [];
  for (let i = 0; i < DETAIL_COUNT; i++) {
    const s = specFor(i);
    const input = detailInput(s, { vendorIds, places, typeId: types[s.type], f, flag });
    const job = await f.run((tx) => (s.series ? createJobInSeries(coordinator, tx, input, series.id) : createJob(coordinator, tx, input)));
    if (job.number !== i + 1) throw new Error(`Detail ${i} got number ${job.number}; the fixture expects numbers 1 to ${DETAIL_COUNT}.`);
    const releaseAt = releaseFor(s);
    const state = s.state ?? "scheduled";
    await db
      .update(jobs)
      .set({ releaseAt, state, ...(state === "canceled" ? { canceledAt: agencyInstant(2035, 6, 1, 9, 0), cancelReason: "Vendor closed the site" } : {}) })
      .where(eq(jobs.id, job.id));
    await seedExtras(db, f, s, job.id);
    details.push({ id: job.id, number: job.number });
  }
  await db.update(vendorLocations).set({ active: false }).where(eq(vendorLocations.id, places.annex));

  // People. Names are made up; every email is on example.test.
  const person = async (role: "personnel" | "assistant_coordinator", name: string, rankName: string | null, extra: Partial<typeof users.$inferInsert> = {}): Promise<Actor> => {
    const rankId = rankName ? f.rank[rankName] : null;
    const { actor } = await makeUser(db, role, `eqv-${name.split(" ")[0].toLowerCase()}@example.test`, { name, rankId, ...extra });
    return { ...actor, rankId };
  };
  const deputy = await person("personnel", "Jordan Kestrel", "Deputy Sheriff", { hireDate: "2020-03-01" });
  const deputyNoRank = await person("personnel", "Riley Thorne", null);
  const assistant = await person("assistant_coordinator", "Sam Calder", "CSO");
  const manager = await person("personnel", "Quinn Harrow", "CSO", { hireDate: "2029-01-01" });
  const vendorManager: Actor = { ...manager, managedVendorIds: [vendorIds.b] };
  await db.insert(vendorManagers).values({ userId: manager.userId, vendorId: vendorIds.b, createdBy: coordinator.userId });
  const fillers = [
    await person("personnel", "Avery Fenwick", "Deputy Sheriff"),
    await person("personnel", "Blair Ostrander", "Deputy Sheriff"),
    await person("personnel", "Casey Wren", "Deputy Sheriff"),
    await person("personnel", "Dana Holloway", "Deputy Sheriff"),
    await person("personnel", "Ellis Marsh", "CSO"),
    await person("personnel", "Finley Brook", "CSO"),
  ];
  const [F0, F1, F2, F3, F4, F5] = fillers;

  // Flags: the deputy holds K9 and lost School Resource Deputy; the assistant holds Incident Commander.
  await db.insert(userQualifications).values([
    { userId: deputy.userId, qualificationId: flag.K9 },
    { userId: deputy.userId, qualificationId: flag["School Resource Deputy"], revokedAt: agencyInstant(2035, 1, 5, 9, 0) },
    { userId: assistant.userId, qualificationId: flag["Incident Commander"] },
    { userId: manager.userId, qualificationId: flag["School Resource Deputy"] },
  ]);
  // Weekdays 6 AM to 3 PM with a 30-minute buffer: the morning and afternoon details on weekdays do not fit.
  await f.run((tx) => setWorkSchedule(deputy, tx, { kind: "weekly", weekdays: [1, 2, 3, 4, 5], shiftStart: "06:00", shiftEnd: "15:00", bufferMinutes: 30 }));
  // Two days on, two off, evenings.
  await f.run((tx) => setWorkSchedule(assistant, tx, { kind: "rotation", cycle: "1100", anchorDate: "2035-06-01", shiftStart: "17:00", shiftEnd: "23:00", bufferMinutes: 0 }));
  await db.insert(hiddenVendors).values({ userId: deputy.userId, vendorId: vendorIds.c });
  await db.insert(vendorRestrictions).values([
    { userId: deputyNoRank.userId, vendorId: vendorIds.b, reason: "Conduct review", createdBy: coordinator.userId },
    { userId: deputyNoRank.userId, vendorId: vendorIds.a, reason: "Old review", createdBy: coordinator.userId, liftedAt: agencyInstant(2035, 2, 1, 9, 0), liftedBy: coordinator.userId },
  ]);
  await db.insert(jobWatches).values([
    { userId: deputy.userId, jobId: details[41].id },
    { userId: deputy.userId, jobId: details[43].id, endedAt: agencyInstant(2035, 6, 2, 9, 0) },
  ]);

  // Sign-ups, one statement each so their order is the order below.
  const positionsOf = async (i: number) => db.select().from(jobPositions).where(eq(jobPositions.jobId, details[i].id)).orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  const on = async (i: number, who: Actor, status: (typeof assignments.$inferInsert)["status"], o: { position?: number; backup?: number; reason?: string } = {}) => {
    const position = (await positionsOf(i))[o.position ?? 0];
    const [job] = await db.select().from(jobs).where(eq(jobs.id, details[i].id));
    const short = status === "pending_short" ? { plannedStartAt: new Date(job.startAt.getTime() + HOUR), plannedEndAt: new Date(job.endAt.getTime() - HOUR) } : {};
    const [row] = await db
      .insert(assignments)
      .values({ jobId: job.id, jobPositionId: position.id, userId: who.userId, status, backupPosition: o.backup ?? null, removalReason: o.reason ?? null, ...short })
      .returning();
    return row;
  };
  // Past details: billed, paid, no-show, late canceled and still signed up.
  await on(3, deputy, "billed");
  await on(3, F0, "paid", { position: 1 });
  await on(6, deputy, "paid");
  await on(9, deputy, "no_show");
  await on(9, F1, "billed", { position: 1 });
  await on(12, F2, "billed");
  await on(15, F0, "late_canceled");
  await on(15, F3, "signed_up");
  await on(18, deputy, "removed", { reason: "Moved to another detail" });
  // Running now: the deputy and a filler fill it.
  await on(20, deputy, "signed_up");
  await on(20, F0, "signed_up");
  // Full, with a backup.
  await on(22, F0, "signed_up");
  await on(22, F1, "signed_up", { position: 1 });
  await on(22, F2, "backup", { backup: 1 });
  await on(23, deputyNoRank, "signed_up");
  // The deputy's spot, offered to someone else (the one open offer); a filler holds the other spot.
  const offered = await on(24, deputy, "signed_up");
  await db.insert(spotGiveaways).values({ assignmentId: offered.id, jobPositionId: offered.jobPositionId, reason: "Family event", status: "open" });
  await on(24, F3, "signed_up");
  await on(25, F1, "signed_up");
  await on(25, deputy, "backup", { backup: 1 });
  // A canceled detail of the vendor manager's vendor: both sign-ups ended with it.
  await on(26, deputy, "canceled");
  await on(26, manager, "canceled");
  // Full on the Calendar's count (a pending shorter shift fills a spot there), open on the job card.
  await on(29, F3, "signed_up");
  await on(29, F2, "pending_short");
  await on(29, deputy, "late_canceled");
  await on(29, deputyNoRank, "backup", { backup: 1 });
  await on(31, deputy, "pending_short");
  await on(32, deputy, "canceled");
  await on(34, deputy, "signed_up");
  await on(35, deputy, "removed", { reason: "Vendor reduced the headcount" });
  await on(36, deputy, "signed_up");
  await on(37, F1, "signed_up");
  await on(37, F5, "pending_short", { position: 1 });
  await on(38, assistant, "signed_up");
  await on(41, F0, "signed_up");
  await on(41, F1, "signed_up");
  await on(41, F2, "late_canceled");
  await on(42, manager, "signed_up");
  await on(44, F5, "canceled");
  await on(47, deputy, "signed_up");
  await on(51, F4, "signed_up", { position: 1 });

  await buildLabels(db);
  return {
    db,
    now: NOW,
    range: RANGE,
    actors: { deputy, deputyNoRank, assistant, coordinator, vendorManager },
    vendors: vendorIds,
    vendorTypes: { venue: venue.id, campus: campus.id },
    places,
    jobTypes: types,
    pos: f.pos,
    details,
    fillers,
  };
}
