import { beforeAll, describe, expect, test } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { auditLog, settings } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { geocoderFor, mapConfigFor } from "@/domain/settings/map-provider";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import type { RequestContext } from "@/domain/training/mode";
import { decryptSecret } from "@/lib/crypto/secrets";
import { runInRequest } from "@/ui/shell/request";
import { saveMapProviderAction, type MapProviderForm } from "@/app/(app)/admin/system/_system/actions";

/**
 * Owner request (2026-11-28): Google as an optional map provider. Admin only and audited; the keys are stored
 * encrypted like the email password, never shown back, never in the audit log, and the server key never reaches
 * the browser. Made-up keys, built at runtime.
 */
const BROWSER = ["fake", "browser", "key", "a1"].join("-");
const SERVER = ["fake", "server", "key", "b2"].join("-");

describe("the map provider setting", () => {
  const get = useTestDb();
  let admin: Actor;
  let coordinator: Actor;
  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "map-admin@example.test")).actor;
    coordinator = (await makeUser(get().db, "coordinator", "map-coord@example.test")).actor;
  });

  const save = (who: Actor, f: Partial<MapProviderForm>) => {
    const ctx: RequestContext = { sessionId: "test", user: who, actor: who, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) };
    return runInRequest(ctx, () => saveMapProviderAction({ provider: "google", browserKey: "", serverKey: "", clearServerKey: false, ...f }));
  };
  const current = () => get().db.transaction((tx) => getSettings(tx));

  test("Google needs a browser key; nothing is saved without one", async () => {
    expect(await save(admin, {})).toMatchObject({ ok: false, fields: { browserKey: "Enter the browser key." } });
    expect((await current()).mapProvider.provider).toBe("osm");
  });

  test("the keys are stored encrypted, trimmed, and a blank field keeps the saved key", async () => {
    expect(await save(admin, { browserKey: ` ${BROWSER} `, serverKey: SERVER })).toMatchObject({ ok: true });
    const m = (await current()).mapProvider;
    expect(m.provider).toBe("google");
    expect(m.browserKeyEnc).not.toContain(BROWSER);
    expect(decryptSecret(m.browserKeyEnc, "map.browserKey")).toBe(BROWSER);
    expect(decryptSecret(m.serverKeyEnc, "map.serverKey")).toBe(SERVER);
    const [row] = await get().db.select().from(settings).limit(1);
    expect(JSON.stringify(row.value)).not.toContain(BROWSER);
    expect(JSON.stringify(row.value)).not.toContain(SERVER);

    expect(await save(admin, {})).toMatchObject({ ok: true });
    expect(decryptSecret((await current()).mapProvider.browserKeyEnc, "map.browserKey")).toBe(BROWSER);
    expect(await save(admin, { clearServerKey: true })).toMatchObject({ ok: true });
    expect((await current()).mapProvider.serverKeyEnc).toBe("");
    expect(geocoderFor(await current())).toEqual({ kind: "google", key: BROWSER });
    await save(admin, { serverKey: SERVER });
  });

  test("each change is audited on its own, showing only that a key is set or changed", async () => {
    const [entry] = await get()
      .db.select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "settings.map_provider"), eq(auditLog.actorUserId, admin.userId)))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(1);
    expect(entry).toBeTruthy();
    const all = JSON.stringify(await get().db.select().from(auditLog));
    expect(all).not.toContain(BROWSER);
    expect(all).not.toContain(SERVER);
    expect(JSON.stringify(entry.after)).toContain("[encrypted, changed]");
  });

  test("coordinators cannot change it, by the action or the settings service", async () => {
    await expect(save(coordinator, { provider: "osm" })).rejects.toThrow();
    await expect(get().db.transaction((tx) => updateSettings(coordinator, tx, { mapProvider: { provider: "osm" } }))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await current()).mapProvider.provider).toBe("google");
  });

  test("the browser config holds the browser key only; switching back to OpenStreetMap switches lookups too", async () => {
    const config = mapConfigFor(await current(), { staff: false });
    expect(config).toMatchObject({ provider: "google", google: { browserKey: BROWSER } });
    expect(JSON.stringify(config)).not.toContain(SERVER);
    expect(await save(admin, { provider: "osm" })).toMatchObject({ ok: true });
    expect(geocoderFor(await current())).toEqual({ kind: "osm" });
    expect(mapConfigFor(await current(), { staff: true })).toMatchObject({ provider: "osm", google: null, warning: null });
  });
});
