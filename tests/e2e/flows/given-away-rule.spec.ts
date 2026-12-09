import { DESKTOP, PHONE, agencyAt, expect, one, test } from "../fixtures";

/**
 * The given-away spots rule (owner decision 2026-12-01), end to end: a coordinator picks "Take over the given-away spot
 * first" on the Sign-up page; on a detail with an empty spot, a new sign-up replaces the deputy giving theirs away at
 * once, the empty spot stays open, and the deputy's panel says who took over.
 */
test("take over first: a new sign-up replaces the deputy giving their spot away, though a spot is empty", async ({ agency, session }) => {
  const title = `Harbor 5K ${agency.tag}`;
  const job = await agency.detail({ title, startAt: agencyAt(4, 7), count: 3 });
  const carmen = await agency.addDeputy(`Carmen Caldwell ${agency.tag}`);
  const sam = await agency.addDeputy(`Sam Okafor ${agency.tag}`);
  const jordan = await agency.addDeputy(`Jordan Example ${agency.tag}`);
  const mine = await agency.signUp(job, carmen);
  await agency.signUp(job, sam);
  const held = async () => (await one<{ n: number }>("select count(*)::int as n from assignments where job_id = $1 and status = 'signed_up'", [job.id])).n;

  try {
    await test.step("a coordinator chooses Take over the given-away spot first on the Sign-up page", async () => {
      const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
      await coordinator.goto("/admin/settings/signup");
      await coordinator.getByLabel("When someone signs up while a spot is being given away").selectOption({ label: "Take over the given-away spot first" });
      await coordinator.getByRole("button", { name: "Save sign-up settings" }).click();
      await expect(coordinator.getByRole("status")).toContainText("Sign-up settings saved.");
    });

    await test.step("Carmen gives her spot away; one spot is still empty", async () => {
      const page = await session(carmen, { viewport: PHONE });
      await page.goto(`/jobs/${job.id}`);
      await page.getByRole("button", { name: "Give away this spot" }).click();
      await page.getByLabel("Reason").fill("Family event");
      await page.getByRole("button", { name: "Give away this spot" }).click();
      await expect(page.getByTestId("sign-up-state")).toHaveText(/Offered: waiting for someone to take over\./);
      expect(await held()).toBe(2);
    });

    await test.step("Jordan signs up and replaces Carmen at once; the empty spot stays open", async () => {
      const other = await session(jordan, { viewport: PHONE });
      await other.goto(`/jobs/${job.id}`);
      await other.getByRole("button", { name: "Sign up for Deputy Sheriff" }).click();
      await other.getByRole("dialog", { name: "Before you sign up" }).getByRole("button", { name: "Accept and sign up" }).click();
      await expect(other.getByTestId("sign-up-state")).toHaveText("You are signed up for this detail.");
      expect((await one<{ status: string }>("select status from assignments where id = $1", [mine])).status).toBe("canceled");
      expect(await held()).toBe(2);
    });

    await test.step("Carmen's panel says Jordan took over", async () => {
      const page = await session(carmen, { viewport: PHONE });
      await page.goto(`/jobs/${job.id}`);
      await expect(page.getByTestId("sign-up-state")).toHaveText(`Taken over by Jordan Example ${agency.tag}. You are no longer on this detail.`);
    });
  } finally {
    // Later specs expect the default rule.
    await agency.settings({ giveawayTakeover: "fill_empty_first" });
  }
});
