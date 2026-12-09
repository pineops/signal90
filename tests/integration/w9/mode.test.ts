import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import type { Tx } from "@/db/client";
import { w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { updateSettings, type SettingsPatch } from "@/domain/settings/settings";
import { assertW9UploadsAllowed, w9FilesInUse, w9Mode, w9sInUse } from "@/domain/w9/in-use";
import { uploadW9 } from "@/domain/w9/w9";
import { createLocalStorage } from "@/lib/storage/local";
import type { Storage } from "@/lib/storage";

const NEEDS_EMAIL = "Enter the email address where people send their W-9.";

describe("the W-9 mode", () => {
  const get = useTestDb();
  let admin: Actor;

  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "w9-mode-admin@example.test")).actor;
  });

  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const save = (patch: SettingsPatch) => run((tx) => updateSettings(admin, tx, patch));

  afterEach(() => save({ w9Enabled: true, w9Storage: "app", w9Email: "" }));

  test("the mode follows the two settings", () => {
    expect(w9Mode({ w9Enabled: false, w9Storage: "outside" })).toBe("off");
    expect(w9Mode({ w9Enabled: true, w9Storage: "app" })).toBe("uploaded");
    expect(w9Mode({ w9Enabled: true, w9Storage: "outside" })).toBe("outside");
  });

  test("Kept outside needs the W-9 email, and the email cannot be blanked while in that mode", async () => {
    await expect(save({ w9Storage: "outside", w9Email: "" })).rejects.toThrow(NEEDS_EMAIL);
    await save({ w9Storage: "outside", w9Email: "w9@example.test" });
    await expect(save({ w9Email: "" })).rejects.toThrow(NEEDS_EMAIL);
  });

  test("uploads are refused when off or kept outside, with the email named", async () => {
    await save({ w9Storage: "outside", w9Email: "w9@example.test" });
    await expect(run((tx) => assertW9UploadsAllowed(tx))).rejects.toThrow("This agency keeps W-9s outside Signal 90. Send your W-9 to w9@example.test.");
    await save({ w9Enabled: false });
    await expect(run((tx) => assertW9UploadsAllowed(tx))).rejects.toThrow("This agency does not use W-9s.");
  });

  test("uploads are allowed in the default mode, and W-9s count as in use when uploaded or kept outside", async () => {
    await run((tx) => assertW9UploadsAllowed(tx));
    expect(await run(w9FilesInUse)).toBe(true);
    await save({ w9Storage: "outside", w9Email: "w9@example.test" });
    expect(await run(w9sInUse)).toBe(true);
    expect(await run(w9FilesInUse)).toBe(false);
  });

  test("an upload under way when W-9s switch to Kept outside keeps no W-9 and removes its stored file", async () => {
    const deputy = (await makeUser(get().db, "personnel", "w9-mode-race@example.test", {}, { w9: false })).actor;
    const local = createLocalStorage(await mkdtemp(join(tmpdir(), "extra-duty-w9-mode-")));
    const removed: string[] = [];
    // The switch commits while the file is being stored, after the upload's first check passed.
    const storage: Storage = {
      put: async (key, body, type) => {
        await local.put(key, body, type);
        await save({ w9Storage: "outside", w9Email: "w9@example.test" });
      },
      get: (key) => local.get(key),
      remove: async (key) => {
        removed.push(key);
        await local.remove(key);
      },
    };
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("race ".repeat(20))]);
    await expect(run((tx) => uploadW9(deputy, tx, pdf, "w9.pdf", storage))).rejects.toThrow("This agency keeps W-9s outside Signal 90. Send your W-9 to w9@example.test.");
    expect(await get().db.select().from(w9s).where(eq(w9s.userId, deputy.userId))).toHaveLength(0);
    expect(removed).toHaveLength(1);
  });
});
