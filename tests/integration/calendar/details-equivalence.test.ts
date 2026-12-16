import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Tx } from "@/db/client";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { calendarEntries, detailCards, filterOptions, NO_FILTERS, type DetailFilters, type DetailRange } from "@/domain/calendar/calendar";
import { listAllJobs } from "@/domain/personnel/views";
import type { JobSort } from "@/domain/jobs/jobs";
import { isStaff } from "@/domain/auth/roles";
import { NOW, normalize, seedEquivalenceData, type EquivalenceWorld } from "./equivalence-data";

/**
 * Release 0.24.0 rewrites how the Details list, Calendar and Map are read. This suite records what detailCards,
 * calendarEntries and filterOptions return on the code before that change, for every actor and filter set below, and
 * fails when any output differs. `S90_RECORD=1` writes the fixture instead of comparing.
 */

const RECORD = process.env.S90_RECORD === "1";
const FIXTURE = fileURLToPath(new URL("./__fixtures__/details-equivalence.json", import.meta.url));
const expected: Record<string, unknown> = !RECORD && existsSync(FIXTURE) ? JSON.parse(readFileSync(FIXTURE, "utf8")) : {};
const recorded: Record<string, unknown> = {};

const DAY = 86_400_000;
/** The code-unit order the default sort gives. */
const byKey = (a: string, b: string) => Number(a > b) - Number(a < b);
const ACTORS = ["deputy", "deputyNoRank", "assistant", "coordinator", "vendorManager"] as const;
const SORTS: JobSort[] = ["date", "vendor", "location", "rate", "total_pay"];

type FilterSet = (w: EquivalenceWorld) => { filters: Partial<DetailFilters>; range?: DetailRange };
const only = (filters: Partial<DetailFilters>): FilterSet => () => ({ filters });

const FILTER_SETS: Record<string, FilterSet> = {
  none: only({}),
  vendor: (w) => ({ filters: { vendorIds: [w.vendors.a] } }),
  "vendor-type": (w) => ({ filters: { vendorTypeIds: [w.vendorTypes.campus] } }),
  type: (w) => ({ filters: { typeIds: [w.jobTypes[2]] } }),
  "position-type": (w) => ({ filters: { positionTypeIds: [w.pos.CSO] } }),
  place: (w) => ({ filters: { locationIds: [w.places.gate, w.places.field] } }),
  status: only({ statuses: ["open"] }),
  "status-filled-past": only({ statuses: ["filled", "past"] }),
  "status-not-released": only({ statuses: ["not_released"] }),
  "status-canceled-requested": only({ statuses: ["canceled", "requested"] }),
  person: (w) => ({ filters: { personId: w.fillers[0].userId } }),
  text: only({ q: "gate" }),
  "text-vendor": only({ q: "Quillmont" }),
  number: (w) => ({ filters: { q: `#${w.details[24].number}` } }),
  "job-number": (w) => ({ filters: { jobNumber: w.details[39].number } }),
  mine: only({ mine: true }),
  "open-only": only({ openOnly: true }),
  week: only({ week: true }),
  flexible: only({ flex: true }),
  eligible: only({ workable: true }),
  "eligible-open-only": only({ workable: true, openOnly: true }),
  ...Object.fromEntries(SORTS.map((sort) => [`sort-${sort}`, only({ sort })])),
  "confidential-only": only({ confidential: "only" }),
  "confidential-hide": only({ confidential: "hide" }),
  "range-401-eligible": (w) => ({ filters: { workable: true }, range: { from: w.range.from, to: new Date(w.range.from.getTime() + 401 * DAY) } }),
  // A "today" list: details from now on, and those that started earlier and are still running.
  upcoming: (w) => ({ filters: {}, range: { from: NOW, to: w.range.to, runningAt: NOW } }),
};

/** The result, or the thrown error's message, so a refusal is recorded too. */
async function attempt(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return await fn();
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

function check(key: string, value: unknown): void {
  const normalized = normalize(value);
  if (RECORD) {
    recorded[key] = normalized;
    return;
  }
  expect(key in expected, `${key} is missing from the fixture; record it with S90_RECORD=1 on unchanged code`).toBe(true);
  expect(normalized, key).toStrictEqual(expected[key]);
}

describe("Details, Calendar and filter outputs match the recording", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let w: EquivalenceWorld;

  beforeAll(async () => {
    w = await seedEquivalenceData(get().db);
  });

  afterAll(() => {
    if (!RECORD || Object.keys(recorded).length === 0) return;
    mkdirSync(dirname(FIXTURE), { recursive: true });
    // One entry per line, keys sorted: a changed output shows as its own line in a diff.
    const lines = Object.keys(recorded)
      .toSorted(byKey)
      .map((k) => `${JSON.stringify(k)}: ${JSON.stringify(recorded[k])}`);
    writeFileSync(FIXTURE, `{\n${lines.join(",\n")}\n}\n`);
  });

  for (const who of ACTORS) {
    for (const [name, set] of Object.entries(FILTER_SETS)) {
      test(`${who}/${name}`, async () => {
        const actor = w.actors[who];
        const { filters, range = w.range } = set(w);
        const f: DetailFilters = { ...NO_FILTERS, ...filters };
        const tx = (fn: (t: Tx) => Promise<unknown>) => attempt(() => w.db.transaction(fn));
        // As the Details and Map pages call it: staff keep details that started.
        check(`${who}/${name}/detailCards`, await tx((t) => detailCards(actor, t, range, f, NOW, { keepStarted: isStaff(actor.role) })));
        check(`${who}/${name}/calendarEntries`, await tx((t) => calendarEntries(actor, t, range, f, NOW)));
        check(`${who}/${name}/filterOptions`, await tx((t) => filterOptions(actor, t, range)));
      });
    }

    // detailCards picks the direction from the sort; the lists' read itself takes both.
    test(`${who}/sorts in both directions`, async () => {
      const actor = w.actors[who];
      for (const sort of SORTS) {
        for (const direction of ["asc", "desc"] as const) {
          const read = await attempt(async () => {
            const { jobs, truncated } = await w.db.transaction((t) => listAllJobs(actor, t, { ...w.range, sort, direction }));
            return { jobs: jobs.map((j) => j.id), truncated };
          });
          check(`${who}/sort-${sort}-${direction}/listAllJobs`, read);
        }
      }
    });
  }

  test("every actor sees details with no filter, and the fixture holds exactly these entries", () => {
    const entries = RECORD ? recorded : expected;
    for (const who of ACTORS) {
      expect((entries[`${who}/none/detailCards`] as { cards: unknown[] }).cards.length, who).toBeGreaterThan(0);
      expect((entries[`${who}/none/calendarEntries`] as { entries: unknown[] }).entries.length, who).toBeGreaterThan(0);
      expect((entries[`${who}/none/filterOptions`] as { vendors: unknown[] }).vendors.length, who).toBeGreaterThan(0);
    }
    if (!RECORD) expect(Object.keys(expected)).toHaveLength(ACTORS.length * (Object.keys(FILTER_SETS).length * 3 + SORTS.length * 2));
  });
});
