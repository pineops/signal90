import { beforeAll, describe, expect, test } from "vitest";
import { useApiDb, bearer, call, sessionToken } from "./helpers";
import { makeUser } from "../users/helpers";
import { seed } from "@/db/seed";
import { POST as createRoute } from "@/app/api/v1/vendors/route";
import { PATCH as updateRoute } from "@/app/api/v1/vendors/[id]/route";

/** A vendor's minimum billable time is set through the API like the coordinator form: minutes, or null for the agency minimum. */
describe("vendor minimum billable time through the API", () => {
  const get = useApiDb();
  let token: string;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    token = await sessionToken(db, (await makeUser(db, "coordinator", "vm-coord@example.test")).row.id);
  });

  const send = (handler: typeof createRoute, path: string, method: string, body: unknown, params?: Record<string, string>) =>
    call(handler, path, { method, headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body), params });

  test("create sets it, update changes and clears it, and a bad value is refused", async () => {
    const created = await send(createRoute, "/api/v1/vendors", "POST", { name: "Minimum Vendor", minimumBillableMinutes: 300 });
    expect(created.status, await created.clone().text()).toBe(201);
    const v = (await created.json()).data;
    expect(v.minimumBillableMinutes).toBe(300);
    const patch = (body: unknown) => send(updateRoute, `/api/v1/vendors/${v.id}`, "PATCH", body, { id: v.id });
    const changed = await patch({ minimumBillableMinutes: 180 });
    expect(changed.status, await changed.clone().text()).toBe(200);
    expect((await changed.json()).data.minimumBillableMinutes).toBe(180);
    const cleared = await patch({ minimumBillableMinutes: null });
    expect((await cleared.json()).data.minimumBillableMinutes).toBeNull();
    expect((await patch({ minimumBillableMinutes: 2000 })).status).toBe(400);
    expect((await patch({ minimumBillableMinutes: 90.5 })).status).toBe(400);
    const plain = await send(createRoute, "/api/v1/vendors", "POST", { name: "Plain Vendor" });
    expect((await plain.json()).data.minimumBillableMinutes).toBeNull();
  });
});
