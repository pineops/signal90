import { beforeAll, describe, expect, test } from "vitest";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { makeUser } from "../users/helpers";
import type { Actor } from "@/domain/actor";
import { createApiKey } from "@/domain/api-keys/api-keys";
import { GET as listUsers, POST as createUser } from "@/app/api/v1/users/route";
import { GET as openapi } from "@/app/api/v1/openapi.json/route";

describe("the assistant coordinator role in the API", () => {
  const get = useApiDb();
  let admin: Actor;
  let adminKey: string;
  let assistantToken: string;

  beforeAll(async () => {
    const db = get().db;
    admin = (await makeUser(db, "admin", "ar-admin@example.test")).actor;
    adminKey = (await db.transaction((tx) => createApiKey(admin, tx, { name: "Assistant role", scopes: ["read", "write"] }))).key;
    assistantToken = await sessionToken(db, (await makeUser(db, "assistant_coordinator", "ar-assistant@example.test")).row.id);
  });

  const post = (token: string, body: unknown) =>
    call(createUser, "/api/v1/users", { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body) });

  test("POST /users creates an assistant coordinator and GET /users returns the role", async () => {
    const res = await post(adminKey, { email: "ar-new@example.test", name: "New Assistant", role: "assistant_coordinator" });
    expect(res.status, await res.clone().text()).toBe(201);
    const list = await call(listUsers, "/api/v1/users", { headers: bearer(adminKey) });
    const rows = (await list.json()).data as Array<{ email: string; role: string }>;
    expect(rows.find((u) => u.email === "ar-new@example.test")?.role).toBe("assistant_coordinator");
  });

  test("an assistant's session cannot create a coordinator or another assistant through the API: 403", async () => {
    for (const role of ["coordinator", "assistant_coordinator", "admin"]) {
      const res = await post(assistantToken, { email: `ar-${role}@example.test`, name: "Nope", role });
      expect(res.status, role).toBe(403);
    }
  });

  test("the OpenAPI document lists assistant_coordinator in the user role enums", async () => {
    const doc = await (await call(openapi, "/api/v1/openapi.json")).json();
    const text = JSON.stringify(doc.paths["/api/v1/users"].post.requestBody);
    expect(text).toContain("assistant_coordinator");
    expect(JSON.stringify(doc.paths["/api/v1/users/{id}"].patch.requestBody)).toContain("assistant_coordinator");
    expect(JSON.stringify(doc.paths["/api/v1/users/bulk"].post.requestBody)).toContain("assistant_coordinator");
  });
});
