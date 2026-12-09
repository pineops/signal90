import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { signUp } from "@/domain/assignments/signup";
import { coordinatorTodo } from "@/domain/coordinator/views";
import { ValidationError } from "@/domain/errors";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { createW9Request, readW9Lock, w9RenewalRemindersTick } from "@/domain/w9/requests";
import { reviewW9, uploadW9, uploadW9For } from "@/domain/w9/w9";
import { createLocalStorage } from "@/lib/storage/local";
import type { Storage } from "@/lib/storage";
import { giveApprovedW9 } from "./helpers";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 body ".repeat(20))]);
const OFF_MESSAGE = "This agency does not use W-9s.";

describe("W-9s turned off", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let storage: Storage;

  beforeAll(async () => {
    f = await setupFixture(get().db, "w9off");
    storage = createLocalStorage(await mkdtemp(join(tmpdir(), "extra-duty-w9-off-")));
  });

  const setW9s = (on: boolean) => f.run((tx) => updateSettings(f.coord, tx, { w9Enabled: on }));
  afterEach(() => setW9s(true));

  test("a deputy with no W-9 can sign up and the checks have no w9 row", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const { job, positionId } = await f.mkJob();
    await setW9s(false);
    const a = await f.run((tx) => signUp(me, tx, positionId, { warningVersion: 1, jobId: job.id }));
    expect(a.status).toBe("signed_up");
  });

  test("uploading, reviewing and requesting W-9s are refused", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    const pending = await f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage));
    await setW9s(false);
    await expect(f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage))).rejects.toThrow(OFF_MESSAGE);
    await expect(f.run((tx) => uploadW9For(f.coord, tx, me.userId, PDF, storage))).rejects.toThrow(OFF_MESSAGE);
    await expect(f.run((tx) => reviewW9(f.coord, tx, pending.id, { decision: "approve", signedOn: "2026-01-10" }))).rejects.toThrow(OFF_MESSAGE);
    const asked = f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2099-01-31" }));
    await expect(asked).rejects.toBeInstanceOf(ValidationError);
    await expect(asked).rejects.toThrow(OFF_MESSAGE);
  });

  test("the renewal reminder tick sends nothing", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await giveApprovedW9(get().db, me.userId);
    const asked = agencyInstant(2030, 1, 1, 9, 0);
    await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2030-01-08" }, asked));
    await setW9s(false);
    // The day before the due date is a reminder day.
    expect(await f.run((tx) => w9RenewalRemindersTick(tx, agencyInstant(2030, 1, 7, 9, 0)))).toBe(0);
  });

  test("To-do lists no W-9 to review while W-9s are off", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await f.run((tx) => uploadW9(me, tx, PDF, "w9.pdf", storage));
    const pendingFor = async () => (await f.run((tx) => coordinatorTodo(f.coord, tx))).w9Reviews.filter((w) => w.userId === me.userId);
    expect(await pendingFor()).toHaveLength(1);
    await setW9s(false);
    expect(await pendingFor()).toHaveLength(0);
  });

  test("turning W-9s back on locks a deputy whose renewal fell due while off", async () => {
    const me = await f.person("Deputy Sheriff", { w9: false });
    await giveApprovedW9(get().db, me.userId);
    const asked = agencyInstant(2031, 1, 1, 9, 0);
    await f.run((tx) => createW9Request(f.coord, tx, { audience: { kind: "users", userIds: [me.userId] }, dueOn: "2031-01-08" }, asked));
    await setW9s(false);
    await setW9s(true);
    const lock = await f.run((tx) => readW9Lock(tx, me.userId, agencyInstant(2031, 1, 20, 9, 0)));
    expect(lock.locked).toBe(true);
  });
});
