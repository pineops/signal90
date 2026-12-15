import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "./helpers";
import { makeUser } from "../users/helpers";
import { useEmailQueue } from "../../setup/email-queue";
import { users } from "@/db/schema";
import { POST as changeEmail } from "@/app/api/v1/users/[id]/email/route";

describe("POST /api/v1/users/{id}/email", () => {
  const get = useApiDb();
  useEmailQueue(get);
  let coordToken: string;
  let coordId: string;
  let assistantToken: string;
  let seq = 0;

  beforeAll(async () => {
    const { db } = get();
    const coord = await makeUser(db, "coordinator", "ue-coord@example.test");
    coordId = coord.row.id;
    coordToken = await sessionToken(db, coordId);
    assistantToken = await sessionToken(db, (await makeUser(db, "assistant_coordinator", "ue-assistant@example.test")).row.id);
  });

  const deputy = async () => (await makeUser(get().db, "personnel", `ue-deputy-${seq++}@example.test`)).row;
  const emailOf = async (id: string) => (await get().db.select({ email: users.email }).from(users).where(eq(users.id, id)))[0].email;
  const post = (token: string, id: string, body: unknown) =>
    call(changeEmail, `/api/v1/users/${id}/email`, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body), params: { id } });

  test("a coordinator changes a deputy's email: 200 with the account", async () => {
    const d = await deputy();
    const res = await post(coordToken, d.id, { email: " UE-New@Example.TEST ", sendInvite: false });
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await res.json()).data).toMatchObject({ id: d.id, email: "ue-new@example.test" });
    expect(await emailOf(d.id)).toBe("ue-new@example.test");
  });

  test("an assistant coordinator is refused: 403, and nothing changes", async () => {
    const d = await deputy();
    const res = await post(assistantToken, d.id, { email: `ue-asst-${seq}@example.test` });
    expect(res.status).toBe(403);
    expect(await emailOf(d.id)).toBe(d.email);
  });

  test("nobody changes their own: 403", async () => {
    const res = await post(coordToken, coordId, { email: `ue-own-${seq}@example.test` });
    expect(res.status).toBe(403);
    expect(await emailOf(coordId)).toBe("ue-coord@example.test");
  });

  test("the person's sign-ins end: a session token that worked before the change is refused after it (401)", async () => {
    const other = (await makeUser(get().db, "coordinator", `ue-other-${seq++}@example.test`)).row;
    const otherToken = await sessionToken(get().db, other.id);
    const before = await post(otherToken, (await deputy()).id, { email: `ue-before-${seq++}@example.test`, sendInvite: false });
    expect(before.status, await before.clone().text()).toBe(200);
    expect((await post(coordToken, other.id, { email: `ue-other-new-${seq++}@example.test`, sendInvite: false })).status).toBe(200);
    expect((await post(otherToken, (await deputy()).id, { email: `ue-after-${seq++}@example.test`, sendInvite: false })).status).toBe(401);
  });

  test("an address in use is refused as a validation error, and nothing changes", async () => {
    const [d, other] = [await deputy(), await deputy()];
    const res = await post(coordToken, d.id, { email: other.email.toUpperCase() });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("validation");
    expect(await emailOf(d.id)).toBe(d.email);
  });

  test("a turned-off account is refused as a validation error, and nothing changes", async () => {
    const off = (await makeUser(get().db, "personnel", `ue-off-${seq++}@example.test`, { active: false })).row;
    for (const sendInvite of [false, true]) {
      const res = await post(coordToken, off.id, { email: `ue-off-new-${seq++}@example.test`, sendInvite });
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe("validation");
    }
    expect(await emailOf(off.id)).toBe(off.email);
  });
});
