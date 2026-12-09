import { beforeAll, describe, expect, test } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "../api/helpers";
import { makeUser } from "../users/helpers";
import { auditLog } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { uploadW9, type W9Row } from "@/domain/w9/w9";
import { GET as myW9 } from "@/app/api/v1/me/w9/route";
import { GET as userW9 } from "@/app/api/v1/users/[id]/w9/route";

/**
 * Owner request (2026-11-28): staff, and each person for their own W-9, view it in the page. The file answers
 * inline only as a PDF, with no-store, nosniff and a sandboxing CSP with no scripts; every view is audited like a
 * download; nobody else gets it.
 */
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 viewer body ".repeat(20))]);

describe("viewing a W-9 in the page", () => {
  const get = useApiDb();
  let owner: Actor;
  let other: Actor;
  let coordinator: Actor;
  let vendor: Actor;
  let first: W9Row;
  let latest: W9Row;
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    const { db } = get();
    owner = (await makeUser(db, "personnel", "view-owner@example.test")).actor;
    other = (await makeUser(db, "personnel", "view-other@example.test")).actor;
    coordinator = (await makeUser(db, "coordinator", "view-coord@example.test")).actor;
    vendor = (await makeUser(db, "vendor", "view-vendor@example.test")).actor;
    first = await db.transaction((tx) => uploadW9(owner, tx, PDF, "w9.pdf"));
    latest = await db.transaction((tx) => uploadW9(owner, tx, Buffer.concat([PDF, Buffer.from(" second")]), "w9.pdf"));
    for (const [k, a] of Object.entries({ owner, other, coordinator, vendor })) tokens[k] = await sessionToken(db, a.userId);
  });

  const view = (who: string, userId: string, query = "inline=1") =>
    call(userW9, `/api/v1/users/${userId}/w9?${query}`, { headers: bearer(tokens[who]), params: { id: userId } });
  const lastRead = async () =>
    (await get().db.select().from(auditLog).where(eq(auditLog.action, "w9.read")).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(1))[0];

  test("staff get the PDF inline with no-store, nosniff and a sandboxing CSP without scripts, and the view is audited", async () => {
    const res = await view("coordinator", owner.userId);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toMatch(/^inline; filename="W-9\.pdf"/);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("sandbox");
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("allow-scripts");
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");
    const audit = await lastRead();
    expect(audit).toMatchObject({ actorUserId: coordinator.userId, entityId: latest.id });
    expect(audit.after).toMatchObject({ userId: owner.userId, w9Id: latest.id, view: "inline" });
  });

  test("an earlier W-9 from the history opens by its id; one of somebody else's is not found", async () => {
    const res = await view("coordinator", owner.userId, `w9=${first.id}&inline=1`);
    expect(res.status).toBe(200);
    expect((await lastRead()).entityId).toBe(first.id);
    expect((await view("coordinator", other.userId, `w9=${first.id}&inline=1`)).status).toBe(404);
  });

  test("the owner views their own, current or earlier, from Profile", async () => {
    const mine = await call(myW9, "/api/v1/me/w9?inline=1", { headers: bearer(tokens.owner) });
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-disposition")).toMatch(/^inline/);
    expect((await view("owner", owner.userId, `w9=${first.id}&inline=1`)).status).toBe(200);
    expect((await lastRead())).toMatchObject({ actorUserId: owner.userId, entityId: first.id });
  });

  test("another deputy and a vendor are refused and nothing is logged as read", async () => {
    const before = await lastRead();
    for (const who of ["other", "vendor"]) {
      const res = await view(who, owner.userId);
      expect([403, 404]).toContain(res.status);
      expect(res.headers.get("content-type")).not.toBe("application/pdf");
    }
    expect((await lastRead()).id).toBe(before.id);
    const reads = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "w9.read"), eq(auditLog.actorUserId, other.userId)));
    expect(reads).toHaveLength(0);
  });

  test("without inline it stays a download", async () => {
    const res = await view("coordinator", owner.userId, "");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment/);
    expect((await lastRead()).after).not.toHaveProperty("view");
  });
});
