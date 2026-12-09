import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "../users/helpers";
import { users } from "@/db/schema";
import type { Tx } from "@/db/client";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { createUser } from "@/domain/users/users";
import { APP_VERSION } from "@/domain/whats-new/notes";
import { canSeeWhatsNew, isNewSince, markWhatsNewSeen, showUpdateBanner, whatsNewSeen } from "@/domain/whats-new/seen";

/** Owner decisions 2026-12-02: the update banner and What's new, and who sees them. */
describe("what's new seen state", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let coordinator: Actor;
  let admin: Actor;
  let deputy: Actor;
  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const setSeen = (a: Actor, v: string | null) => get().db.update(users).set({ whatsNewSeen: v }).where(eq(users.id, a.userId));

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    coordinator = (await makeUser(db, "coordinator", "wn-coord@example.test")).actor;
    admin = (await makeUser(db, "admin", "wn-admin@example.test")).actor;
    deputy = (await makeUser(db, "personnel", "wn-deputy@example.test")).actor;
  });

  test("a new account starts at this version, so it gets no banner", async () => {
    const user = await run((tx) => createUser(coordinator, tx, { email: "wn-new@example.test", name: "New Hire", phone: null, role: "personnel", rankId: null, badgeNumber: null }));
    const seen = await run((tx) => whatsNewSeen({ userId: user.id, role: "personnel", rankId: null, vendorId: null }, tx));
    expect(seen).toBe(APP_VERSION);
    expect(showUpdateBanner(seen, "live")).toBe(false);
  });

  test("missed updates show the banner and are marked new until seen", async () => {
    await setSeen(deputy, "0.5.0");
    const seen = await run((tx) => whatsNewSeen(deputy, tx));
    expect(showUpdateBanner(seen, "live")).toBe(true);
    expect(isNewSince(APP_VERSION, seen)).toBe(true);
    expect(isNewSince("0.6.0", seen)).toBe(true);
    expect(isNewSince("0.5.0", seen)).toBe(false);
    await run((tx) => markWhatsNewSeen(deputy, tx));
    const after = await run((tx) => whatsNewSeen(deputy, tx));
    expect(after).toBe(APP_VERSION);
    expect(showUpdateBanner(after, "live")).toBe(false);
  });

  test("a newer stored version (an install rolled back) shows nothing and is never lowered", async () => {
    await setSeen(deputy, "9.0.0");
    const seen = await run((tx) => whatsNewSeen(deputy, tx));
    expect(showUpdateBanner(seen, "live")).toBe(false);
    expect(isNewSince(APP_VERSION, seen)).toBe(false);
    await run((tx) => markWhatsNewSeen(deputy, tx));
    expect(await run((tx) => whatsNewSeen(deputy, tx))).toBe("9.0.0");
  });

  test("no stored version, or training, shows no banner", async () => {
    await setSeen(deputy, null);
    expect(showUpdateBanner(await run((tx) => whatsNewSeen(deputy, tx)), "live")).toBe(false);
    expect(showUpdateBanner("0.5.0", "training")).toBe(false);
    expect(isNewSince(APP_VERSION, null)).toBe(false);
  });

  test("vendors never see it; deputies follow the agency switch; staff always see it", async () => {
    const on = await run((tx) => getSettings(tx));
    expect(on.deputiesSeeWhatsNew).toBe(true);
    expect(canSeeWhatsNew("personnel", on, "live")).toBe(true);
    expect(canSeeWhatsNew("vendor", on, "live")).toBe(false);
    const off = await run((tx) => updateSettings(coordinator, tx, { deputiesSeeWhatsNew: false }));
    expect(canSeeWhatsNew("personnel", off, "live")).toBe(false);
    expect(canSeeWhatsNew("coordinator", off, "live")).toBe(true);
    expect(canSeeWhatsNew("admin", off, "live")).toBe(true);
    expect(canSeeWhatsNew("vendor", off, "live")).toBe(false);
    await run((tx) => updateSettings(admin, tx, { deputiesSeeWhatsNew: true }));
  });

  test("vendors never see it, and nobody sees it in training", async () => {
    const on = await run((tx) => getSettings(tx));
    expect(canSeeWhatsNew("coordinator", on, "training")).toBe(false);
    expect(canSeeWhatsNew("personnel", on, "training")).toBe(false);
    expect(canSeeWhatsNew("coordinator", on, "live")).toBe(true);
  });

  test("two settings saves at once keep both changes: the second waits for the first and reads what it saved", async () => {
    const { db } = get();
    let release!: () => void;
    let saved!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const firstSaved = new Promise<void>((r) => (saved = r));
    const first = db.transaction(async (tx) => {
      await updateSettings(coordinator, tx, { deputiesSeeWhatsNew: false });
      saved();
      await held;
    });
    await firstSaved;
    const second = db.transaction((tx) => updateSettings(admin, tx, { rollingCapWindowHours: 30 }));
    try {
      await waitForLockWaits(db);
    } finally {
      release();
    }
    await first;
    const after = await second;
    expect(after.deputiesSeeWhatsNew).toBe(false);
    expect(after.rollingCapWindowHours).toBe(30);
    await run((tx) => updateSettings(admin, tx, { deputiesSeeWhatsNew: true, rollingCapWindowHours: 24 }));
  });

  test("a deputy cannot change the switch", async () => {
    await expect(run((tx) => updateSettings(deputy, tx, { deputiesSeeWhatsNew: false }))).rejects.toBeInstanceOf(ForbiddenError);
  });
});
