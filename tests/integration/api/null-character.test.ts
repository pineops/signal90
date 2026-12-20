import { beforeAll, describe, expect, test } from "vitest";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { POST as hideRoute } from "@/app/api/v1/me/hidden-vendors/route";
import { POST as locationRoute } from "@/app/api/v1/vendors/[id]/locations/route";

/**
 * A null character inside a JSON value is a plain 400, not a server error: the database cannot store or compare one
 * (Postgres 22021). Found by the API fuzzer, 2026-12-05, on ids and free text alike.
 */
describe("a null character in an API body", () => {
  const get = useApiDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: string;
  let coordinator: string;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "nul");
    deputy = await sessionToken(db, (await f.person()).userId);
    coordinator = await sessionToken(db, f.coord.userId);
  });

  const post = (handler: typeof hideRoute, path: string, token: string, body: unknown, params: Record<string, string> = {}) =>
    call(handler, path, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body), params });

  test("in an id the database looks up", async () => {
    const res = await post(hideRoute, "/api/v1/me/hidden-vendors", deputy, { vendorId: "a\u0000b" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toBe("A value is not in the right format.");
  });

  test("in free text the database stores", async () => {
    const res = await post(locationRoute, `/api/v1/vendors/${f.vendorId}/locations`, coordinator, { name: "Gate\u0000A", address: "1 Main St, Springfield", lat: 39.78, lng: -89.65 }, { id: f.vendorId });
    expect(res.status).toBe(400);
  });
});
