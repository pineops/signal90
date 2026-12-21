import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, jobs, users, vendorManagers, vendorUsers } from "@/db/schema";
import { POST as seriesRoute } from "@/app/api/v1/jobs/series/route";
import { POST as jobRoute } from "@/app/api/v1/jobs/route";
import { POST as holdRoute } from "@/app/api/v1/jobs/[id]/hold/route";
import { POST as assignRoute } from "@/app/api/v1/jobs/[id]/assign/route";
import { POST as removeRoute } from "@/app/api/v1/assignments/[id]/remove/route";
import { PUT as hireRoute } from "@/app/api/v1/users/[id]/hire-date/route";

/** Routes for moving existing work into Signal 90: a series on many dates, hold, assigning and removing people, date of hire. */
describe("setup and migration routes", () => {
  const get = useApiDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let coord: string;
  let deputyToken: string;
  let typeId: string;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "mig");
    coord = await sessionToken(db, f.coord.userId);
    deputyToken = await sessionToken(db, (await f.person()).userId);
    typeId = (await db.select({ typeId: jobs.typeId }).from(jobs).limit(1))[0]?.typeId ?? (await f.mkJob()).job.typeId;
  });

  const send = (handler: typeof seriesRoute, path: string, method: string, body: unknown, params: Record<string, string> = {}, as = coord) =>
    call(handler, path, { method, headers: { ...bearer(as), "content-type": "application/json" }, body: JSON.stringify(body), params });

  test("POST /jobs/series creates one detail per date, linked as one series", async () => {
    const res = await send(seriesRoute, "/api/v1/jobs/series", "POST", {
      vendorId: f.vendorId,
      locationId: null,
      typeId,
      title: "Gate watch",
      startAt: "2035-08-01T23:00:00Z",
      endAt: "2035-08-02T03:00:00Z",
      positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
      dates: ["2035-08-03", "2035-08-01", "2035-08-02"],
    });
    expect(res.status, await res.clone().text()).toBe(201);
    const made = (await res.json()).data as Array<{ id: string; seriesId: string; startAt: string }>;
    expect(made).toHaveLength(3);
    expect(new Set(made.map((j) => j.seriesId)).size).toBe(1);
    expect(made.map((j) => j.startAt)).toEqual(["2035-08-01T23:00:00.000Z", "2035-08-02T23:00:00.000Z", "2035-08-03T23:00:00.000Z"]);
    expect((await send(seriesRoute, "/api/v1/jobs/series", "POST", { vendorId: f.vendorId, typeId, title: "No dates", startAt: "2035-08-01T23:00:00Z", endAt: "2035-08-02T03:00:00Z", positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }], dates: [] })).status).toBe(400);
    // A missing time or a reminder note that is not text is refused plainly, not answered with a server error.
    const base = { vendorId: f.vendorId, typeId, title: "Bad", startAt: "2035-08-01T23:00:00Z", endAt: "2035-08-02T03:00:00Z", positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }], dates: ["2035-08-01"] };
    const without = (key: string) => Object.fromEntries(Object.entries(base).filter(([k]) => k !== key));
    // Seconds too: each date takes the times to the minute, so 23:00:05 to 23:00:45 would become a 24-hour detail.
    const seconds = { ...base, startAt: "2035-08-01T23:00:05Z", endAt: "2035-08-01T23:00:45Z" };
    for (const body of [without("startAt"), without("endAt"), { ...base, reminderNote: 123 }, seconds]) {
      const bad = await send(seriesRoute, "/api/v1/jobs/series", "POST", body);
      expect(bad.status, await bad.clone().text()).toBe(400);
    }
  });

  test("a repeated create (a retried request) is refused as a duplicate unless allowDuplicate is true (owner decision 2026-12-21)", async () => {
    const one = { vendorId: f.vendorId, locationId: null, typeId, title: "Retried", startAt: "2035-10-01T23:00:00Z", endAt: "2035-10-02T03:00:00Z", positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }] };
    const first = await send(jobRoute, "/api/v1/jobs", "POST", one);
    expect(first.status, await first.clone().text()).toBe(201);
    const again = await send(jobRoute, "/api/v1/jobs", "POST", one);
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("already has this vendor, place, start and end");
    expect((await send(jobRoute, "/api/v1/jobs", "POST", { ...one, allowDuplicate: true })).status).toBe(201);
    // A series that repeats a live detail on any date is refused whole, and the message names that date.
    const series = { ...one, title: "Retried series", dates: ["2035-09-28", "2035-10-01"] };
    const refused = await send(seriesRoute, "/api/v1/jobs/series", "POST", series);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("2035-10-01: Detail #");
    expect((await send(seriesRoute, "/api/v1/jobs/series", "POST", { ...series, allowDuplicate: true })).status).toBe(201);
    expect(await get().db.select({ id: jobs.id }).from(jobs).where(eq(jobs.title, "Retried series"))).toHaveLength(2);
  });

  test("POST /jobs/{id}/hold holds one detail, or this and the later ones of its series", async () => {
    const res = await send(seriesRoute, "/api/v1/jobs/series", "POST", {
      vendorId: f.vendorId,
      typeId,
      title: "Holdable",
      startAt: "2035-09-01T23:00:00Z",
      endAt: "2035-09-02T03:00:00Z",
      positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
      dates: ["2035-09-01", "2035-09-02", "2035-09-03"],
    });
    const [first, second, third] = (await res.json()).data as Array<{ id: string }>;
    const one = await send(holdRoute, `/api/v1/jobs/${first.id}/hold`, "POST", { scope: "one" }, { id: first.id });
    expect(one.status, await one.clone().text()).toBe(200);
    expect((await one.json()).data.map((j: { id: string }) => j.id)).toEqual([first.id]);
    const later = await send(holdRoute, `/api/v1/jobs/${second.id}/hold`, "POST", { scope: "series" }, { id: second.id });
    expect((await later.json()).data.map((j: { id: string }) => j.id)).toEqual([second.id, third.id]);
    const held = await get().db.select({ id: jobs.id, held: jobs.held }).from(jobs).where(eq(jobs.seriesId, (await get().db.select().from(jobs).where(eq(jobs.id, first.id)))[0].seriesId!));
    expect(held.every((j) => j.held)).toBe(true);
    expect((await send(holdRoute, `/api/v1/jobs/${first.id}/hold`, "POST", { scope: "one" }, { id: first.id }, deputyToken)).status).toBe(403);
  });

  test("POST /jobs/{id}/assign puts a person on a position; POST /assignments/{id}/remove takes them off with a comment", async () => {
    const { job, positionId } = await f.mkJob();
    const deputy = await f.person();
    const res = await send(assignRoute, `/api/v1/jobs/${job.id}/assign`, "POST", { positionId, userId: deputy.userId, notify: false }, { id: job.id });
    expect(res.status, await res.clone().text()).toBe(201);
    const a = (await res.json()).data;
    expect(a).toMatchObject({ userId: deputy.userId, jobPositionId: positionId, status: "signed_up" });
    const other = await f.mkJob();
    expect((await send(assignRoute, `/api/v1/jobs/${other.job.id}/assign`, "POST", { positionId, userId: deputy.userId }, { id: other.job.id })).status).toBe(404);

    expect((await send(removeRoute, `/api/v1/assignments/${a.id}/remove`, "POST", { comment: "" }, { id: a.id })).status).toBe(400);
    const removed = await send(removeRoute, `/api/v1/assignments/${a.id}/remove`, "POST", { comment: "Moved to another detail" }, { id: a.id });
    expect(removed.status, await removed.clone().text()).toBe(200);
    const [row] = await get().db.select().from(assignments).where(and(eq(assignments.id, a.id)));
    expect(row.status).not.toBe("signed_up");
  });

  test("deputies, vendor logins and a vendor manager of another vendor are refused, the same whether the position matches or not", async () => {
    const { db } = get();
    const { job, positionId } = await f.mkJob();
    const elsewhere = await f.mkJob();
    const vendor = await makeUser(db, "vendor", "mig-vendor@example.test");
    await db.insert(vendorUsers).values({ userId: vendor.row.id, vendorId: f.vendorId });
    const manager = await f.person();
    await db.insert(vendorManagers).values({ userId: manager.userId, vendorId: f.otherVendorId });
    const deputy = await f.person();
    const placed = (await (await send(assignRoute, `/api/v1/jobs/${job.id}/assign`, "POST", { positionId, userId: deputy.userId, notify: false }, { id: job.id })).json()).data;
    const series = { vendorId: f.vendorId, typeId, title: "Not theirs", startAt: "2035-10-01T23:00:00Z", endAt: "2035-10-02T03:00:00Z", positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }], dates: ["2035-10-01"] };

    for (const as of [deputyToken, await sessionToken(db, vendor.row.id), await sessionToken(db, manager.userId)]) {
      const assign = (pid: string) => send(assignRoute, `/api/v1/jobs/${job.id}/assign`, "POST", { positionId: pid, userId: deputy.userId, notify: false }, { id: job.id }, as);
      expect((await assign(positionId)).status).toBe(403);
      expect((await assign(elsewhere.positionId)).status).toBe(403);
      expect((await send(holdRoute, `/api/v1/jobs/${job.id}/hold`, "POST", { scope: "one" }, { id: job.id }, as)).status).toBe(403);
      expect((await send(removeRoute, `/api/v1/assignments/${placed.id}/remove`, "POST", { comment: "Not theirs" }, { id: placed.id }, as)).status).toBe(403);
      expect((await send(seriesRoute, "/api/v1/jobs/series", "POST", series, {}, as)).status).toBe(403);
    }
    expect((await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, placed.id)))[0].s).toBe("signed_up");
  });

  test("PUT /users/{id}/hire-date sets and clears a date of hire", async () => {
    const deputy = await f.person();
    const path = `/api/v1/users/${deputy.userId}/hire-date`;
    const set = await send(hireRoute, path, "PUT", { hireDate: "2015-01-05" }, { id: deputy.userId });
    expect(set.status, await set.clone().text()).toBe(200);
    expect((await get().db.select({ d: users.hireDate }).from(users).where(eq(users.id, deputy.userId)))[0].d).toBe("2015-01-05");
    expect((await send(hireRoute, path, "PUT", { hireDate: "2999-01-01" }, { id: deputy.userId })).status).toBe(400);
    await send(hireRoute, path, "PUT", { hireDate: null }, { id: deputy.userId });
    expect((await get().db.select({ d: users.hireDate }).from(users).where(eq(users.id, deputy.userId)))[0].d).toBeNull();
    expect((await send(hireRoute, path, "PUT", { hireDate: "2015-01-05" }, { id: deputy.userId }, deputyToken)).status).toBe(403);
  });
});
