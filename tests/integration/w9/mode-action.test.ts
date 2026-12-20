import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import type { Actor } from "@/domain/actor";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import type { RequestContext } from "@/domain/training/mode";
import { runInRequest } from "@/ui/shell/request";
import { saveW9EmailAction, setW9ModeAction } from "@/app/(app)/admin/_admin/actions";
import { w9ModeInput } from "@/app/(app)/admin/w9/w9-mode-input";

/**
 * The W-9 choice on the W-9 page: Off and Uploaded in Signal 90 save the mode only, so whatever is half typed in the
 * address box never blocks them and the stored address stays. Kept outside sends the address; Save address saves the
 * address alone.
 */
describe("the W-9 choice and the address box", () => {
  const get = useTestDb();
  let admin: Actor;
  beforeAll(async () => {
    admin = (await makeUser(get().db, "admin", "w9-choice-admin@example.test")).actor;
  });

  const ctx = (): RequestContext => ({ sessionId: "test", user: admin, actor: admin, mode: "live", practiceRole: null, run: (fn) => get().db.transaction(fn) });
  const choose = (input: ReturnType<typeof w9ModeInput>) => runInRequest(ctx(), () => setW9ModeAction(input));
  const saveAddress = (email: string) => runInRequest(ctx(), () => saveW9EmailAction({ email }));
  const current = () => get().db.transaction((tx) => getSettings(tx));

  afterEach(() => get().db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage: "app", w9Email: "" })));

  test("with an invalid address typed, Off and Uploaded succeed and the stored address is unchanged", async () => {
    expect(await choose(w9ModeInput("outside", "w9@example.test"))).toMatchObject({ ok: true, message: "W-9s are kept outside Signal 90." });
    expect(await choose(w9ModeInput("off", "w9@exa"))).toMatchObject({ ok: true, message: "W-9s turned off. Stored W-9s are kept." });
    expect(await current()).toMatchObject({ w9Enabled: false, w9Storage: "outside", w9Email: "w9@example.test" });
    expect(await choose(w9ModeInput("uploaded", ""))).toMatchObject({ ok: true, message: "W-9s are uploaded and reviewed in Signal 90." });
    expect(await current()).toMatchObject({ w9Enabled: true, w9Storage: "app", w9Email: "w9@example.test" });
  });

  test("Kept outside and Save address send the address, and an invalid one is refused on the field", async () => {
    expect(await choose(w9ModeInput("outside", "w9@exa"))).toMatchObject({ ok: false, fields: { email: "Enter a valid email address." } });
    expect(await choose(w9ModeInput("outside", " "))).toMatchObject({ ok: false, fields: { email: "Enter the email address where people send their W-9." } });
    expect(await saveAddress("w9@exa")).toMatchObject({ ok: false, fields: { email: "Enter a valid email address." } });
    expect(await saveAddress(" office@example.test ")).toEqual({ ok: true, message: "W-9 address saved." });
    expect((await current()).w9Email).toBe("office@example.test");
  });

  test("Save address saves the address alone, so a page opened before another admin turned W-9s off keeps them off", async () => {
    expect(await choose(w9ModeInput("outside", "w9@example.test"))).toMatchObject({ ok: true });
    // Another admin turns W-9s off; this page still shows Kept outside.
    expect(await choose(w9ModeInput("off", ""))).toMatchObject({ ok: true });
    expect(await saveAddress("w9.office@example.test")).toEqual({ ok: true, message: "W-9 address saved." });
    expect(await current()).toMatchObject({ w9Enabled: false, w9Storage: "outside", w9Email: "w9.office@example.test" });
    // Blank is refused while the choice is Kept outside (or Off after it), and allowed once W-9s are uploaded.
    expect(await saveAddress(" ")).toMatchObject({ ok: false, fields: { email: "Enter the email address where people send their W-9." } });
    expect(await choose(w9ModeInput("uploaded", ""))).toMatchObject({ ok: true });
    expect(await saveAddress("")).toEqual({ ok: true, message: "W-9 address saved." });
  });
});
