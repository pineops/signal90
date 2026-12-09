import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { assignments, notifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { claimSpot } from "@/domain/assignments/backups";
import { assignPerson } from "@/domain/assignments/coordinator";
import { offerSpot } from "@/domain/assignments/giveaway";
import { joinBackup, signUp } from "@/domain/assignments/signup";
import { updateSettings } from "@/domain/settings/settings";
import { HOUR, setupFixture } from "./helpers";

/** Owner decision 2026-12-01: an agency setting picks whether a sign-up fills an empty spot or takes over a given-away one first. */
describe("the given-away spots rule", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  const warn = { warningVersion: 1 };

  beforeAll(async () => {
    f = await setupFixture(get().db, "gr");
  });
  afterEach(async () => {
    await f.run((tx) => updateSettings(f.coord, tx, { giveawayTakeover: "fill_empty_first" }));
  });

  const rule = (giveawayTakeover: "fill_empty_first" | "take_over_first") => f.run((tx) => updateSettings(f.coord, tx, { giveawayTakeover }));
  const status = async (id: string) => (await get().db.select().from(assignments).where(eq(assignments.id, id)))[0].status;
  const told = async (userId: string) => (await get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, "giveaway.taken_over")))).length;

  /** 10 spots, `signed` deputies on it, and the ones at `giving` (0-based) giving their spots away, in that order. */
  async function detail(signed: number, giving: number[], count = 10) {
    const { job, positionId } = await f.mkJob({ count });
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    const people: Array<{ actor: Actor; id: string }> = [];
    for (let i = 0; i < signed; i++) {
      const actor = await f.person();
      people.push({ actor, id: (await f.run((tx) => signUp(actor, tx, positionId, { ...warn, now }))).id });
    }
    for (const i of giving) await f.run((tx) => offerSpot(people[i].actor, tx, people[i].id, "Plans changed", now));
    const sign = async () => {
      const a = await f.person();
      return { actor: a, row: await f.run((tx) => signUp(a, tx, positionId, { ...warn, now })) };
    };
    return { job, positionId, people, now, sign };
  }

  test("fill empty spots first: the 8th fills spot 8 and #2 stays on", async () => {
    const d = await detail(7, [1]);
    const eighth = await d.sign();
    expect(eighth.row.status).toBe("signed_up");
    expect(await status(d.people[1].id)).toBe("signed_up");
  });

  test("take over first: the 8th replaces #2 at once, both are told, and three spots stay open", async () => {
    await rule("take_over_first");
    const d = await detail(7, [1]);
    const eighth = await d.sign();
    expect(await status(d.people[1].id)).toBe("canceled");
    expect(await told(d.people[1].actor.userId)).toBe(1);
    expect(await told(eighth.actor.userId)).toBe(1);
    const held = await get().db.select().from(assignments).where(and(eq(assignments.jobPositionId, d.positionId), eq(assignments.status, "signed_up")));
    expect(held).toHaveLength(7);
  });

  test("take over first with two give-aways: the oldest goes first, then the next", async () => {
    await rule("take_over_first");
    const d = await detail(7, [4, 1]);
    await d.sign();
    expect([await status(d.people[4].id), await status(d.people[1].id)]).toEqual(["canceled", "signed_up"]);
    await d.sign();
    expect(await status(d.people[1].id)).toBe("canceled");
  });

  test("take over first: a coordinator's plain assign fills an empty spot", async () => {
    await rule("take_over_first");
    const d = await detail(7, [1]);
    const p = await f.person();
    await f.run((tx) => assignPerson(f.coord, tx, d.positionId, p.userId, { now: d.now, notify: false }));
    expect(await status(d.people[1].id)).toBe("signed_up");
  });

  test("take over first: a backup claiming a turn replaces the giver", async () => {
    await rule("take_over_first");
    // Full detail, one backup: the give-away offers the backup a turn.
    const d = await detail(2, [], 2);
    const b = await f.person();
    await f.run((tx) => joinBackup(b, tx, d.positionId, { ...warn, now: d.now }));
    await f.run((tx) => offerSpot(d.people[0].actor, tx, d.people[0].id, "Plans changed", d.now));
    await f.run((tx) => claimSpot(b, tx, d.positionId, { ...warn, now: d.now }));
    expect(await status(d.people[0].id)).toBe("canceled");
  });
});
