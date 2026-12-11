import { beforeAll, describe, expect, test } from "vitest";
import { useApiDb, bearer, call, sessionToken } from "./helpers";
import { makeUser } from "../users/helpers";
import { seed } from "@/db/seed";
import { updateSettings } from "@/domain/settings/settings";
import { approvedW9 } from "@/domain/w9/w9";
import { POST as receivedRoute } from "@/app/api/v1/users/[id]/w9/received/route";

/** Recording a W-9 received outside Signal 90 through the API, as the Received form on a person's W-9 card does. */
describe("POST /users/{id}/w9/received", () => {
  const get = useApiDb();
  let coord: string;
  let deputyId: string;
  let deputyToken: string;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    const admin = await makeUser(db, "admin", "w9r-admin@example.test");
    await db.transaction((tx) => updateSettings(admin.actor, tx, { w9Storage: "outside", w9Email: "w9@example.test" }));
    coord = await sessionToken(db, (await makeUser(db, "coordinator", "w9r-coord@example.test")).row.id);
    const deputy = await makeUser(db, "personnel", "w9r-deputy@example.test");
    deputyId = deputy.row.id;
    deputyToken = await sessionToken(db, deputyId);
  });

  const post = (userId: string, body: unknown, as = coord) =>
    call(receivedRoute, `/api/v1/users/${userId}/w9/received`, { method: "POST", headers: { ...bearer(as), "content-type": "application/json" }, body: JSON.stringify(body), params: { id: userId } });

  test("records the W-9 on file with its signature date", async () => {
    const res = await post(deputyId, { signedOn: "2026-12-01" });
    expect(res.status, await res.clone().text()).toBe(201);
    const data = (await res.json()).data;
    expect(data).toMatchObject({ status: "approved", signedOn: "2026-12-01" });
    expect(typeof data.id).toBe("string");
    const onFile = await get().db.transaction((tx) => approvedW9(tx, deputyId));
    expect(onFile?.signedOn).toBe("2026-12-01");
  });

  test("answers with the date as stored, without the spaces sent", async () => {
    const res = await post(deputyId, { signedOn: " 2026-11-30 " });
    expect(res.status, await res.clone().text()).toBe(201);
    expect((await res.json()).data.signedOn).toBe("2026-11-30");
  });

  test("refuses a future date, an unknown person and a deputy's own call", async () => {
    expect((await post(deputyId, { signedOn: "2999-01-01" })).status).toBe(400);
    expect((await post("01a00000-0000-7000-8000-000000000000", { signedOn: "2026-12-01" })).status).toBe(404);
    expect((await post(deputyId, { signedOn: "2026-12-01" }, deputyToken)).status).toBe(403);
  });
});
