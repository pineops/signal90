import { localInput } from "@/app/(app)/_personnel/format";
import { DESKTOP, PHONE, agencyAt, expect, one, test } from "../fixtures";

/**
 * Backup turns timed by how far away the detail is (owner decisions 2026-12-01): a spot given away four days out gives
 * backup #1 three hours; a coordinator moves that deadline, sets one hour for every turn on the detail, then ends the
 * turn, and backup #2 gets an hour.
 */
test("a backup turn four days out is 3 hours; a coordinator moves it, sets every turn to 1 hour and ends it", async ({ agency, session }) => {
  const title = `Harbor regatta ${agency.tag}`;
  const job = await agency.detail({ title, startAt: agencyAt(4, 18) });
  const kai = await agency.addDeputy(`Kai Benton ${agency.tag}`);
  const noor = await agency.addDeputy(`Noor Haddad ${agency.tag}`);
  await agency.signUp(job, agency.deputy);
  await agency.signUp(job, kai, 1);
  await agency.signUp(job, noor, 2);
  const openTurn = () => one<{ id: string; ends_at: Date; seconds: number; user_id: string }>(
    "select o.id, o.ends_at, extract(epoch from o.ends_at - o.created_at)::int as seconds, a.user_id from spot_offers o join assignments a on a.id = o.offered_to_assignment_id where o.job_position_id = $1 and o.status = 'open'",
    [job.positionId],
  );

  await test.step("Drew gives the spot away; backup #1 gets 3 hours and the alert gives the deadline", async () => {
    const drew = await session(agency.deputy, { viewport: PHONE });
    await drew.goto(`/jobs/${job.id}`);
    await drew.getByRole("button", { name: "Give away this spot" }).click();
    await drew.getByLabel("Reason").fill("Family emergency");
    await drew.getByRole("button", { name: "Give away this spot" }).click();
    await expect(drew.getByTestId("sign-up-state")).toHaveText(/Offered: waiting for someone to take over\./);
    const turn = await openTurn();
    expect(turn.user_id).toBe(kai.id);
    expect(Math.abs(turn.seconds - 3 * 3600)).toBeLessThan(5);
    const first = await session(kai, { viewport: PHONE });
    await first.goto("/alerts");
    await expect(first.getByRole("main")).toContainText(/Claim it by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} [AP]M\./);
  });

  const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
  const turns = coordinator.getByRole("region", { name: "Backup turns" });

  await test.step("the coordinator moves this turn's deadline two hours later", async () => {
    await coordinator.goto(`/jobs/${job.id}?tab=manage`);
    await expect(turns).toContainText(`Deputy Sheriff: ${kai.name}, until`);
    const before = await openTurn();
    const later = new Date(before.ends_at.getTime() + 2 * 3_600_000);
    await turns.getByRole("button", { name: "Change this turn" }).click();
    await turns.getByLabel("New deadline").fill(localInput(later));
    await turns.getByRole("button", { name: "Save deadline" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: "Deadline changed. The backup was told." })).toBeVisible();
    expect(Math.abs((await openTurn()).ends_at.getTime() - later.getTime())).toBeLessThan(60_000);
  });

  await test.step("every turn on this detail: 1 hour; the open turn moves to an hour from now", async () => {
    await turns.getByRole("button", { name: "Change this turn" }).click();
    await turns.getByLabel("Every turn on this detail").check();
    await turns.getByLabel("Turn length").selectOption({ label: "1 hour" });
    await turns.getByRole("button", { name: "Use for every turn" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: "Every backup turn on this detail uses the new length." })).toBeVisible();
    expect((await one<{ m: number }>("select backup_turn_minutes as m from jobs where id = $1", [job.id])).m).toBe(60);
    await expect(turns).toContainText("Every turn on this detail: 1 hour.");
  });

  await test.step("ending the turn now gives backup #2 an hour", async () => {
    await turns.getByRole("button", { name: "Change this turn" }).click();
    await turns.getByRole("button", { name: "End this turn now" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: "Turn ended. The spot went to the next in line." })).toBeVisible();
    const next = await openTurn();
    expect(next.user_id).toBe(noor.id);
    expect(Math.abs(next.seconds - 3600)).toBeLessThan(5);
    await expect(turns).toContainText(`Deputy Sheriff: ${noor.name}, until`);
  });
});
