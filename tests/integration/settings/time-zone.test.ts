import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { auditLog, jobTypes, jobs, users, vendors } from "@/db/schema";
import { runInMode, type Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { releaseAt } from "@/domain/release/release";
import { getSettings, saveSettings, TRAINING_ZONE_MESSAGE, updateSettings } from "@/domain/settings/settings";
import { agencyDayKey, agencyInstant, agencyTimeZone, DEFAULT_AGENCY_TIME_ZONE, setAgencyTimeZone } from "@/domain/time/agency-time";
import { GROUPS, groupValues } from "@/app/(app)/admin/_admin/settings-groups";
import { saveGroup } from "@/app/(app)/admin/_admin/settings-save";

/** Owner decision: the agency time zone is an admin setting, Central by default. */
describe("the agency time zone setting", () => {
  const get = useTestDb();
  let admin: Actor;
  let coordinator: Actor;

  beforeAll(async () => {
    const rows = await get()
      .db.insert(users)
      .values([
        { name: "Admin", email: "tz-admin@example.test", role: "admin" },
        { name: "Coord", email: "tz-coord@example.test", role: "coordinator" },
      ])
      .returning();
    admin = { userId: rows[0].id, role: "admin", rankId: null, vendorId: null };
    coordinator = { userId: rows[1].id, role: "coordinator", rankId: null, vendorId: null };
  });

  afterEach(async () => {
    await get().db.transaction((tx) => updateSettings(admin, tx, { agencyTimeZone: DEFAULT_AGENCY_TIME_ZONE }));
    setAgencyTimeZone(DEFAULT_AGENCY_TIME_ZONE);
  });

  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);

  test("a new install is Central, and reading the settings makes their zone current", async () => {
    setAgencyTimeZone("America/Denver");
    expect((await run((tx) => getSettings(tx))).agencyTimeZone).toBe("America/Chicago");
    expect(agencyTimeZone()).toBe("America/Chicago");
  });

  test("a zone save that rolls back leaves the saved zone current", async () => {
    await expect(
      run(async (tx) => {
        await saveSettings(admin, tx, { agencyTimeZone: "America/Denver" });
        throw new Error("rolled back");
      }),
    ).rejects.toThrow("rolled back");
    expect(agencyTimeZone()).toBe("America/Chicago");
  });

  test("a zone save moves release dates in the new zone without changing the current zone before it commits", async () => {
    const start = agencyInstant(2035, 7, 10, 8, 0);
    const release = { releaseDayOfMonth: 15, releaseTime: "16:00" };
    const id = await run(async (tx) => {
      const [v] = await tx.insert(vendors).values({ name: "TZ Race Vendor" }).returning({ id: vendors.id });
      const [t] = await tx.insert(jobTypes).values({ name: "TZ Race Type" }).returning({ id: jobTypes.id });
      const [j] = await tx
        .insert(jobs)
        .values({ vendorId: v.id, typeId: t.id, title: "TZ race", startAt: start, endAt: new Date(start.getTime() + 4 * 3600_000), rateCents: 5000, state: "active", releaseAt: releaseAt(start, release) })
        .returning({ id: jobs.id });
      return j.id;
    });
    // Other requests read the committed zone meanwhile, so the save must not depend on, or change, the current zone.
    const during = await run(async (tx) => {
      await saveSettings(admin, tx, { agencyTimeZone: "America/Denver" });
      return agencyTimeZone();
    });
    expect(during).toBe("America/Chicago");
    const [row] = await get().db.select({ releaseAt: jobs.releaseAt }).from(jobs).where(eq(jobs.id, id));
    // 4:00 PM Mountain on June 15.
    expect(row.releaseAt?.toISOString()).toBe("2035-06-15T22:00:00.000Z");
    await get().db.delete(jobs).where(eq(jobs.id, id));
  });

  test("release dates follow the zone they are given, whatever zone is current", () => {
    setAgencyTimeZone("America/Chicago");
    const start = new Date("2035-07-10T14:00:00Z");
    expect(releaseAt(start, { releaseDayOfMonth: 15, releaseTime: "16:00", timeZone: "America/Denver" }).toISOString()).toBe("2035-06-15T22:00:00.000Z");
    expect(agencyTimeZone()).toBe("America/Chicago");
  });

  test("saving a zone changes the zone a release time is computed in afterwards, and moves unopened release dates", async () => {
    const start = agencyInstant(2035, 6, 10, 8, 0);
    const release = { releaseDayOfMonth: 15, releaseTime: "16:00" };
    const id = await run(async (tx) => {
      const [v] = await tx.insert(vendors).values({ name: "TZ Vendor" }).returning({ id: vendors.id });
      const [t] = await tx.insert(jobTypes).values({ name: "TZ Type" }).returning({ id: jobTypes.id });
      const [j] = await tx
        .insert(jobs)
        .values({ vendorId: v.id, typeId: t.id, title: "TZ", startAt: start, endAt: new Date(start.getTime() + 4 * 3600_000), rateCents: 5000, state: "active", releaseAt: releaseAt(start, release) })
        .returning({ id: jobs.id });
      return j.id;
    });
    // 4:00 PM Central on May 15.
    expect(releaseAt(start, release).toISOString()).toBe("2035-05-15T21:00:00.000Z");

    const saved = await run((tx) => saveSettings(admin, tx, { agencyTimeZone: "America/Los_Angeles" }));
    expect(saved.settings.agencyTimeZone).toBe("America/Los_Angeles");
    expect(saved.releaseDatesMoved).toBe(1);
    // The next settings read after the commit makes the saved zone current.
    await run((tx) => getSettings(tx));
    expect(agencyTimeZone()).toBe("America/Los_Angeles");
    // The same detail instant now releases at 4:00 PM Pacific.
    expect(releaseAt(start, release).toISOString()).toBe("2035-05-15T23:00:00.000Z");
    expect((await get().db.select().from(jobs).where(eq(jobs.id, id)))[0].releaseAt?.toISOString()).toBe("2035-05-15T23:00:00.000Z");

    const entries = await get().db.select().from(auditLog).where(eq(auditLog.action, "settings.time_zone"));
    expect(entries.at(-1)).toMatchObject({ before: { agencyTimeZone: "America/Chicago" }, after: { agencyTimeZone: "America/Los_Angeles" } });

    // Another process's view: a later read keeps the saved zone current.
    setAgencyTimeZone(DEFAULT_AGENCY_TIME_ZONE);
    await run((tx) => getSettings(tx));
    expect(agencyTimeZone()).toBe("America/Los_Angeles");
    expect(agencyDayKey(new Date("2035-01-01T07:00:00Z"))).toBe("2034-12-31");
  });

  test("an unknown zone is refused and nothing changes", async () => {
    await expect(run((tx) => updateSettings(admin, tx, { agencyTimeZone: "Mars/Olympus_Mons" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => updateSettings(admin, tx, { agencyTimeZone: "Mars/Olympus_Mons" }))).rejects.toThrow("agencyTimeZone: Choose a time zone from the list.");
    expect((await run((tx) => getSettings(tx))).agencyTimeZone).toBe("America/Chicago");
    expect(agencyTimeZone()).toBe("America/Chicago");
  });

  test("only admins can change it", async () => {
    await expect(run((tx) => updateSettings(coordinator, tx, { agencyTimeZone: "America/Denver" }))).rejects.toThrow(new ForbiddenError("Only admins can change: agencyTimeZone."));
  });

  test("the Agency profile form saves it, and refuses an unknown zone beside the field", async () => {
    const group = GROUPS["time-zone"];
    const now = await run((tx) => getSettings(tx));
    expect(groupValues(group, now)).toEqual({ agencyTimeZone: "America/Chicago" });
    const bad = await run((tx) => saveGroup(admin, tx, group, { agencyTimeZone: "Nowhere" }));
    expect(bad).toEqual({ ok: false, error: "Check Agency time zone. Nothing was saved.", fields: { agencyTimeZone: "Choose a time zone from the list." } });
    const ok = await run((tx) => saveGroup(admin, tx, group, { agencyTimeZone: "America/Phoenix" }));
    // A new zone reports the release dates it moved, like a new release time.
    expect(ok).toMatchObject({ ok: true, message: expect.stringMatching(/^Saved\. /) });
    await run((tx) => getSettings(tx));
    expect(agencyTimeZone()).toBe("America/Phoenix");
  });

  test("training reads the live zone and cannot change it", async () => {
    await run((tx) => updateSettings(admin, tx, { agencyTimeZone: "America/New_York" }));
    await run((tx) => getSettings(tx));
    // The same database stands in for training's here: its row says New York, as live does.
    const inTraining = await runInMode("training", () => run((tx) => getSettings(tx)));
    expect(inTraining.agencyTimeZone).toBe("America/New_York");
    setAgencyTimeZone("America/Denver");
    expect((await runInMode("training", () => run((tx) => getSettings(tx)))).agencyTimeZone).toBe("America/Denver");
    expect(agencyTimeZone()).toBe("America/Denver");
    await expect(runInMode("training", () => run((tx) => updateSettings(admin, tx, { agencyTimeZone: "America/Chicago" })))).rejects.toThrow(TRAINING_ZONE_MESSAGE);
  });
});
