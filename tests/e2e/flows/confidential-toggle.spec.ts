import { DESKTOP, agencyAt, expect, test } from "../fixtures";

/**
 * Owner report (2026-11-28): after "Make it confidential" went through, the Manage card kept its confirm step open
 * with the typed reason, now worded for the opposite change. After a change, both directions, the card shows the new
 * state at once, with no reload: the note, one button, no reason field, and the rest of the page to match.
 */
test("the confidential switch closes its confirm step after each change, both ways, without a reload", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Escort ${agency.tag}`, startAt: agencyAt(9, 12), releaseAt: null });
  const page = await session(agency.coordinator, { viewport: DESKTOP });
  await page.goto(`/jobs/${job.number}?tab=manage`);
  const card = page.getByTestId("manage-detail");
  // Marks the document; a reload would drop it.
  await page.evaluate(() => Object.assign(window, { __noReload: true }));

  await test.step("on: the note says confidential and only Make it not confidential is offered", async () => {
    await card.getByRole("button", { name: "Make it confidential" }).click();
    await card.getByLabel("Reason for making it confidential").fill("i wanna");
    await card.getByRole("button", { name: "Make it confidential" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Marked confidential." })).toBeVisible();
    await expect(card.getByText("Confidential: only assistant coordinators, coordinators, admins and the people assigned can see it.")).toBeVisible();
    await expect(card.getByRole("button", { name: "Make it not confidential" })).toHaveCount(1);
    await expect(card.getByLabel(/Reason for making it/)).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Keep as is" })).toHaveCount(0);
    await expect(card.getByText("Confidential", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Hold" })).toHaveCount(0);
  });

  await test.step("off: the same, the other way, and the reason field starts empty", async () => {
    await card.getByRole("button", { name: "Make it not confidential" }).click();
    await expect(card.getByLabel("Reason for making it not confidential")).toHaveValue("");
    await card.getByLabel("Reason for making it not confidential").fill("No longer needed");
    await card.getByRole("button", { name: "Make it not confidential" }).click();
    await expect(page.getByRole("status").filter({ hasText: "No longer confidential." })).toBeVisible();
    await expect(card.getByText(/^Confidential hides it from everyone/)).toBeVisible();
    await expect(card.getByRole("button", { name: "Make it confidential" })).toHaveCount(1);
    await expect(card.getByLabel(/Reason for making it/)).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Keep as is" })).toHaveCount(0);
  });

  expect(await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload)).toBe(true);
});
