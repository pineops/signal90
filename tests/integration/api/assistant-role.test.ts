import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { makeUser } from "../users/helpers";
import { addressReviews, auditLog, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { createApiKey } from "@/domain/api-keys/api-keys";
import { updateSettings } from "@/domain/settings/settings";
import { cleanMailingAddress, updateOwnContact } from "@/domain/users/contact";
import { GET as listUsers, POST as createUser } from "@/app/api/v1/users/route";
import { PATCH as patchUser } from "@/app/api/v1/users/[id]/route";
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
    const doc = await (await call(openapi, "/api/v1/openapi.json", { headers: bearer(adminKey) })).json();
    const text = JSON.stringify(doc.paths["/api/v1/users"].post.requestBody);
    expect(text).toContain("assistant_coordinator");
    expect(JSON.stringify(doc.paths["/api/v1/users/{id}"].patch.requestBody)).toContain("assistant_coordinator");
    expect(JSON.stringify(doc.paths["/api/v1/users/bulk"].post.requestBody)).toContain("assistant_coordinator");
  });
});

/** Owner decision 10: a mailing address sent through PATCH /users/{id} follows the same rules as the person's page. */
describe("a mailing address changed through PATCH /users/{id}", () => {
  const get = useApiDb();
  let admin: Actor;
  let adminKey: string;
  let assistant: Actor;
  let assistantToken: string;

  beforeAll(async () => {
    const db = get().db;
    admin = (await makeUser(db, "admin", "ma-admin@example.test")).actor;
    adminKey = (await db.transaction((tx) => createApiKey(admin, tx, { name: "Mailing address", scopes: ["read", "write"] }))).key;
    assistant = (await makeUser(db, "assistant_coordinator", "ma-assistant@example.test")).actor;
    assistantToken = await sessionToken(db, assistant.userId);
  });

  const patch = (token: string, id: string, body: unknown) =>
    call(patchUser, `/api/v1/users/${id}`, { method: "PATCH", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body), params: { id } });
  const stored = async (id: string) => (await get().db.select().from(users).where(eq(users.id, id)))[0];
  const selfEdit = (on: boolean) => get().db.transaction((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: on }));

  test("an assistant's own address is refused while staff address self-edit is off; an unchanged one passes", async () => {
    await get().db.update(users).set({ mailingAddress: "1 First St, Springfield, IL 62701" }).where(eq(users.id, assistant.userId));
    await selfEdit(false);
    try {
      const res = await patch(assistantToken, assistant.userId, { mailingAddress: "2 Second St, Springfield, IL 62701" });
      expect(res.status).toBe(403);
      expect((await res.json()).error.message).toBe("Your coordinator manages your mailing address.");
      expect((await stored(assistant.userId)).mailingAddress).toBe("1 First St, Springfield, IL 62701");
      const echo = await patch(assistantToken, assistant.userId, { name: "Ma Assistant", mailingAddress: "1 First St, Springfield, IL 62701" });
      expect(echo.status, await echo.clone().text()).toBe(200);
    } finally {
      await selfEdit(true);
    }
  });

  test("a coordinator's change is cleaned, audited and closes an open review as corrected", async () => {
    const deputy = (await makeUser(get().db, "personnel", "ma-deputy@example.test")).actor;
    await get().db.transaction((tx) => updateOwnContact(deputy, tx, { phone: null, mailingAddress: "7 Wrong St", mailingCheck: "kept" }));
    const typed = "7 right sample st, miami, FL 33100";
    const was = (await stored(deputy.userId)).mailingAddress;
    const res = await patch(adminKey, deputy.userId, { mailingAddress: typed });
    expect(res.status, await res.clone().text()).toBe(200);
    const cleaned = cleanMailingAddress(typed);
    expect(cleaned).not.toBe(typed);
    expect((await stored(deputy.userId)).mailingAddress).toBe(cleaned);
    expect((await res.json()).data.mailingAddress).toBe(cleaned);
    const [review] = await get().db.select().from(addressReviews).where(eq(addressReviews.userId, deputy.userId));
    expect(review.outcome).toBe("corrected");
    // The admin's own entry, not the deputy's from their Profile save above.
    const byAdmin = await get().db
      .select({ before: auditLog.before, after: auditLog.after })
      .from(auditLog)
      .where(and(eq(auditLog.entityId, deputy.userId), eq(auditLog.action, "user.contact_update"), eq(auditLog.actorUserId, admin.userId)));
    expect(byAdmin).toEqual([{ before: { mailingAddress: was }, after: { mailingAddress: cleaned } }]);
  });
});
