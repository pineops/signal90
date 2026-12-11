import { beforeAll, describe, expect, test } from "vitest";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { makeUser } from "../users/helpers";
import { seed } from "@/db/seed";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import type { Actor } from "@/domain/actor";
import { GET, PATCH } from "@/app/api/v1/agency/notifications/route";

describe("/api/v1/agency/notifications", () => {
  const get = useApiDb();
  let coord: string;
  let deputy: string;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    coord = await sessionToken(db, (await makeUser(db, "coordinator", "an-coord@example.test")).row.id);
    deputy = await sessionToken(db, (await makeUser(db, "personnel", "an-deputy@example.test")).row.id);
    admin = (await makeUser(db, "admin", "an-admin@example.test")).actor;
  });

  const patch = (token: string, body: unknown) =>
    call(PATCH, "/api/v1/agency/notifications", { method: "PATCH", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body) });
  const channels = async () => (await get().db.transaction((tx) => getSettings(tx))).notificationChannels;

  test("a coordinator turns a switch off and reads it back", async () => {
    const res = await patch(coord, { channels: { "job.reactivated": { vendor: { email: false } } } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await channels()).toEqual({ "job.reactivated": { vendor: { email: false } } });
    const read = await call(GET, "/api/v1/agency/notifications", { headers: bearer(coord) });
    expect(read.status).toBe(200);
    expect((await read.json()).data.channels).toEqual({ "job.reactivated": { vendor: { email: false } } });
  });

  // Controller ruling 3: older callers still send and read the staff group.
  test("the old staff group is still accepted on PATCH for every staff group, and read back as a read-only value", async () => {
    const res = await patch(coord, { channels: { "access_review.reminder": { staff: { email: false } }, "invoice.review_waiting": { staff: { push: false } } } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await channels()).toMatchObject({
      "access_review.reminder": { coordinator: { email: false }, admin: { email: false } },
      "invoice.review_waiting": { assistant: { push: false }, coordinator: { push: false }, admin: { push: false } },
    });
    expect((await channels())["access_review.reminder"]).not.toHaveProperty("staff");
    expect((await res.json()).data.channels["invoice.review_waiting"]).toEqual({ assistant: { push: false }, coordinator: { push: false }, admin: { push: false }, staff: { push: false } });

    // On only when every staff group that has the type is on.
    expect((await patch(coord, { channels: { "invoice.review_waiting": { assistant: { push: true }, coordinator: { push: true } } } })).status).toBe(200);
    const read = async () => (await (await call(GET, "/api/v1/agency/notifications", { headers: bearer(coord) })).json()).data.channels;
    expect((await read())["invoice.review_waiting"]).toEqual({ assistant: { push: true }, coordinator: { push: true }, admin: { push: false }, staff: { push: false } });
    expect((await patch(coord, { channels: { "invoice.review_waiting": { admin: { push: true } } } })).status).toBe(200);
    expect((await read())["invoice.review_waiting"]).toEqual({ assistant: { push: true }, coordinator: { push: true }, admin: { push: true }, staff: { push: true } });

    // Sending a read back unchanged changes nothing.
    expect((await patch(coord, { channels: { "invoice.review_waiting": { admin: { push: false } } } })).status).toBe(200);
    const before = await channels();
    expect((await patch(coord, { channels: await read() })).status).toBe(200);
    expect(await channels()).toEqual(before);
  });

  // Final review, notifications 1 and 2: a 0.18.0 script reads, changes staff and sends the whole type back.
  test("a read with only staff changed, sent back whole, applies; a clash or staff on a type with no staff group is refused", async () => {
    const all = { assistant: { email: true }, coordinator: { email: true }, admin: { email: true } };
    expect((await patch(coord, { channels: { "deputyNote.submitted": all } })).status).toBe(200);
    const read = async () => (await (await call(GET, "/api/v1/agency/notifications", { headers: bearer(coord) })).json()).data.channels;
    const type = (await read())["deputyNote.submitted"];
    const res = await patch(coord, { channels: { "deputyNote.submitted": { ...type, staff: { email: false } } } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await channels())["deputyNote.submitted"]).toEqual({ assistant: { email: false }, coordinator: { email: false }, admin: { email: false } });
    expect((await res.json()).data.channels["deputyNote.submitted"].staff).toEqual({ email: false });

    // A staff group sent unchanged from storage takes the staff value.
    const echo = await patch(coord, { channels: { "deputyNote.submitted": { coordinator: { email: true }, staff: { email: true }, admin: { email: false } } } });
    expect(echo.status, await echo.clone().text()).toBe(200);
    expect((await channels())["deputyNote.submitted"]).toEqual(all);

    // Changed to neither what is stored nor the staff value: refused, and nothing in the request is saved.
    const mixed = { assistant: { email: false }, coordinator: { email: true }, admin: { email: true } };
    expect((await patch(coord, { channels: { "deputyNote.submitted": mixed } })).status).toBe(200);
    const conflict = await patch(coord, { channels: { "deputyNote.submitted": { coordinator: { email: false }, staff: { email: true } } } });
    expect(conflict.status).toBe(400);
    expect((await conflict.json()).error.message).toBe(
      "Deputy note submitted: the email switch sent for Coordinators does not match the one sent for Coordinators and admins. Send one of them.",
    );
    const refused = await patch(coord, { channels: { "deputyNote.submitted": { staff: { email: true } }, "job.changed": { staff: { push: false } } } });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toBe("Detail changed has no push for Coordinators and admins.");
    expect((await channels())["deputyNote.submitted"]).toEqual(mixed);
  });

  test("a locked type cannot be turned off: 400 and nothing changes", async () => {
    const before = await channels();
    const res = await patch(coord, { channels: { "auth.sign_in_code": { personnel: { email: false } } } });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/cannot be turned off/);
    expect(await channels()).toEqual(before);
  });

  test("while W-9s are off the W-9 switches are left out of the replies, and kept for when W-9s are back on", async () => {
    const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    const read = async () => (await (await call(GET, "/api/v1/agency/notifications", { headers: bearer(coord) })).json()).data.channels;
    expect((await patch(coord, { channels: { "w9.rejected": { personnel: { email: false } } } })).status).toBe(200);
    try {
      await setW9s(false);
      expect(await read()).not.toHaveProperty("w9.rejected");
      const res = await patch(coord, { channels: { "job.changed": { personnel: { push: false } } } });
      expect((await res.json()).data.channels).not.toHaveProperty("w9.rejected");
      expect(await channels()).toHaveProperty(["w9.rejected"], { personnel: { email: false } });
      await setW9s(true);
      expect(await read()).toHaveProperty(["w9.rejected"], { personnel: { email: false } });
    } finally {
      await setW9s(true);
    }
  });

  test("while W-9s are off a request that sets a W-9 switch is refused and nothing is saved; while on it is accepted", async () => {
    const setW9s = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: on }));
    try {
      await setW9s(false);
      const before = await channels();
      for (const sent of [{ "w9.renewal_requested": { personnel: { email: false } } }, { "w9.approved": { personnel: { push: false } }, "job.changed": { personnel: { email: false } } }]) {
        const res = await patch(coord, { channels: sent });
        expect(res.status).toBe(400);
        expect((await res.json()).error.message).toBe("This agency does not use W-9s.");
      }
      expect(await channels()).toEqual(before);
      expect((await patch(coord, { channels: { "job.changed": { personnel: { email: false } } } })).status).toBe(200);
      await setW9s(true);
      const res = await patch(coord, { channels: { "w9.renewal_requested": { personnel: { email: false } } } });
      expect(res.status).toBe(200);
      expect((await res.json()).data.channels).toHaveProperty(["w9.renewal_requested"], { personnel: { email: false } });
    } finally {
      await setW9s(true);
    }
  });

  test("personnel are forbidden", async () => {
    expect((await patch(deputy, { channels: { "job.changed": { personnel: { email: false } } } })).status).toBe(403);
    expect((await call(GET, "/api/v1/agency/notifications", { headers: bearer(deputy) })).status).toBe(403);
  });
});
