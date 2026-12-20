import { DEFAULT_BACKUP_TURNS } from "@/domain/settings/backup-turns";
import { PHONE, expect, one, test } from "../fixtures";

/**
 * Backup turns at each distance from the start (owner decisions 2026-12-01), with the default ranges: a deputy gives a
 * spot away 8 days, 30 hours, 18 hours and 6 hours before the start, and the backup's turn is 8 hours, 2 hours, 1 hour
 * and none (first come). Then, with the clock moved, a turn that runs out at 24 hours passes to backup #2 with the
 * shorter turn for under 24 hours.
 */
test("a spot given away 8 days, 30 hours, 18 hours and 6 hours out gives backups 8 h, 2 h, 1 h and first come", async ({ agency, session, clock }) => {
  const HOUR = 3_600_000;
  // The lengths below are the default ranges, offered in order.
  await agency.settings({ backupTurns: DEFAULT_BACKUP_TURNS, backupOfferMode: "sequential" });
  // A detail starting `hours` from now, to the minute, with one deputy on its only spot and `backups` backups.
  const detail = async (label: string, hours: number, backups: number) => {
    const startAt = new Date(Math.floor((Date.now() + hours * HOUR) / 60_000) * 60_000);
    const job = await agency.detail({ title: `${label} ${agency.tag}`, startAt });
    const holder = await agency.addDeputy(`Holder ${label} ${agency.tag}`);
    await agency.signUp(job, holder);
    const line = [];
    for (let i = 1; i <= backups; i++) {
      // Names, not numbers: test emails are made from the letters of the name.
      const b = await agency.addDeputy(`${["First", "Second"][i - 1]} backup ${label} ${agency.tag}`);
      await agency.signUp(job, b, i);
      line.push(b);
    }
    return { job, holder, line };
  };
  const giveAway = async (d: Awaited<ReturnType<typeof detail>>) => {
    const page = await session(d.holder, { viewport: PHONE });
    await page.goto(`/jobs/${d.job.id}`);
    await page.getByRole("button", { name: "Give away this spot" }).click();
    await page.getByLabel("Reason").fill("Plans changed");
    await page.getByRole("button", { name: "Give away this spot" }).click();
    await expect(page.getByTestId("sign-up-state")).toHaveText(/Offered: waiting for someone to take over\./);
  };
  type Turn = { ends_at: Date; seconds: number; user_id: string };
  const openTurn = (positionId: string) =>
    one<Turn | undefined>(
      "select o.ends_at, extract(epoch from o.ends_at - o.created_at)::int as seconds, a.user_id from spot_offers o join assignments a on a.id = o.offered_to_assignment_id where o.job_position_id = $1 and o.status = 'open'",
      [positionId],
    );
  const expectTurn = async (positionId: string, hours: number, userId: string) => {
    const turn = await openTurn(positionId);
    expect(turn?.user_id).toBe(userId);
    expect(Math.abs((turn?.seconds ?? 0) - hours * 3600)).toBeLessThan(10);
  };

  for (const [label, out, hours] of [
    ["Eight days out", 8 * 24, 8],
    ["Thirty hours out", 30, 2],
    ["Eighteen hours out", 18, 1],
  ] as const) {
    await test.step(`${label}: backup #1 gets ${hours} hour${hours === 1 ? "" : "s"} and sees the deadline`, async () => {
      const d = await detail(label, out, 1);
      await giveAway(d);
      await expectTurn(d.job.positionId, hours, d.line[0].id);
      const backup = await session(d.line[0], { viewport: PHONE });
      await backup.goto(`/jobs/${d.job.id}`);
      await expect(backup.getByRole("button", { name: "Take the open spot" })).toBeVisible();
      await backup.goto("/alerts");
      await expect(backup.getByRole("main")).toContainText(/Claim it by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} [AP]M\./);
    });
  }

  await test.step("6 hours out: no backup turn; first come, first served, and anyone eligible can take it", async () => {
    const d = await detail("Six hours out", 6, 1);
    await giveAway(d);
    expect(await openTurn(d.job.positionId)).toBeUndefined();
    const backup = await session(d.line[0], { viewport: PHONE });
    await backup.goto("/alerts");
    await expect(backup.getByRole("main")).toContainText("First come, first served.");
    const someone = await agency.addDeputy(`Outsider ${agency.tag}`);
    const outsider = await session(someone, { viewport: PHONE });
    await outsider.goto(`/jobs/${d.job.id}`);
    await outsider.getByRole("button", { name: "Take over this spot" }).click();
    await outsider.getByRole("dialog", { name: "Before you sign up" }).getByRole("button", { name: "Accept and take over" }).click();
    await expect(outsider.getByTestId("sign-up-state")).toHaveText("You are signed up for this detail.");
    const holders = await one<{ ids: string[] }>("select array_agg(user_id) as ids from assignments where job_id = $1 and status = 'signed_up'", [d.job.id]);
    expect(holders.ids).toEqual([someone.id]);
  });

  await test.step("26 hours out: backup #1 gets 2 hours; when that runs out below 24 hours, backup #2 gets 1 hour", async () => {
    const d = await detail("Twenty-six hours out", 26, 2);
    await giveAway(d);
    await expectTurn(d.job.positionId, 2, d.line[0].id);
    const first = await openTurn(d.job.positionId);
    // Move the detail's clock past backup #1's deadline, then run the backup-offer job as the worker would.
    await clock.advance(d.job.id, new Date(first!.ends_at.getTime() + 60_000));
    await clock.tick("backup-offer");
    await expectTurn(d.job.positionId, 1, d.line[1].id);
  });
});
