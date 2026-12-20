import { beforeAll, describe, expect, test } from "vitest";
import { useApiDb, bearer, call, sessionToken } from "./helpers";
import { makeUser } from "../users/helpers";
import { vendors } from "@/db/schema";
import { seed } from "@/db/seed";
import { GET as listRoute, POST as addRoute } from "@/app/api/v1/vendors/[id]/contacts/route";
import { PATCH as changeRoute } from "@/app/api/v1/vendors/[id]/contacts/[contactId]/route";
import { PUT as activeRoute } from "@/app/api/v1/vendors/[id]/contacts/[contactId]/active/route";

/** A vendor's site contacts through the API, as on the vendor's page: added, listed, changed and deactivated, never deleted. */
describe("vendor site contacts through the API", () => {
  const get = useApiDb();
  let coord: string;
  let deputy: string;
  let vendorId: string;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    coord = await sessionToken(db, (await makeUser(db, "coordinator", "vc-coord@example.test")).row.id);
    deputy = await sessionToken(db, (await makeUser(db, "personnel", "vc-deputy@example.test")).row.id);
    vendorId = (await db.insert(vendors).values({ name: "Contact Vendor" }).returning())[0].id;
  });

  const send = (handler: typeof addRoute, path: string, method: string, body: unknown, params: Record<string, string>, as = coord) =>
    call(handler, path, { method, headers: { ...bearer(as), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), params });
  const base = () => `/api/v1/vendors/${vendorId}/contacts`;

  test("adds, lists, changes and deactivates a site contact", async () => {
    const added = await send(addRoute, base(), "POST", { name: "Test Site Contact", phone: "(305) 555-0142", email: "Site.Contact@Example.test" }, { id: vendorId });
    expect(added.status, await added.clone().text()).toBe(201);
    const c = (await added.json()).data;
    expect(c).toMatchObject({ name: "Test Site Contact", phone: "305-555-0142", email: "site.contact@example.test", active: true });

    const listed = await send(listRoute, base(), "GET", undefined, { id: vendorId });
    expect((await listed.json()).data.map((x: { id: string }) => x.id)).toEqual([c.id]);

    const changed = await send(changeRoute, `${base()}/${c.id}`, "PATCH", { notes: "Ask at the front desk." }, { id: vendorId, contactId: c.id });
    expect(changed.status, await changed.clone().text()).toBe(200);
    expect((await changed.json()).data.notes).toBe("Ask at the front desk.");

    const off = await send(activeRoute, `${base()}/${c.id}/active`, "PUT", { active: false }, { id: vendorId, contactId: c.id });
    expect((await off.json()).data.active).toBe(false);
    const after = await send(listRoute, `${base()}?includeInactive=true`, "GET", undefined, { id: vendorId });
    expect((await after.json()).data[0].active).toBe(false);
  });

  test("a contact is changed only under its own vendor's path", async () => {
    const { db } = get();
    const otherId = (await db.insert(vendors).values({ name: "Other Contact Vendor" }).returning())[0].id;
    const added = await send(addRoute, base(), "POST", { name: "Path Contact", phone: "(305) 555-0143" }, { id: vendorId });
    const c = (await added.json()).data;
    const wrong = `/api/v1/vendors/${otherId}/contacts/${c.id}`;
    expect((await send(changeRoute, wrong, "PATCH", { notes: "Wrong vendor" }, { id: otherId, contactId: c.id })).status).toBe(404);
    expect((await send(activeRoute, `${wrong}/active`, "PUT", { active: false }, { id: otherId, contactId: c.id })).status).toBe(404);
    const listed = await send(listRoute, base(), "GET", undefined, { id: vendorId });
    expect((await listed.json()).data.find((x: { id: string }) => x.id === c.id)).toMatchObject({ notes: null, active: true });
  });

  test("refuses a contact without a valid phone, and a deputy", async () => {
    expect((await send(addRoute, base(), "POST", { name: "No Phone", phone: "555" }, { id: vendorId })).status).toBe(400);
    expect((await send(addRoute, base(), "POST", { name: "Deputy Try", phone: "850-555-1234" }, { id: vendorId }, deputy)).status).toBe(403);
  });
});
