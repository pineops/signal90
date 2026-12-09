import { uuidv7 } from "uuidv7";
import { DESKTOP, PHONE, agencyAt, agencyDay, expect, sql, test } from "../fixtures";

/**
 * Shift teams and approval requests (owner decision 2026-12-02), end to end: a deputy on a shift that covers a detail
 * is refused naming the shift, asks a coordinator to approve with a note, and the coordinator approves it from To-do.
 */
test("a deputy on shift requests approval and a coordinator approves", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Lakeside concert ${agency.tag}`, startAt: agencyAt(4, 10), count: 2 });
  const casey = await agency.addDeputy(`Casey Morgan ${agency.tag}`);
  const team = `Alpha ${agency.tag}`;
  const teamId = uuidv7();
  const timeId = uuidv7();
  // Alpha works every day, 6 AM to 6 PM: the 10 AM detail falls inside the shift.
  await sql("insert into shift_teams (id, name, cycle, anchor_date) values ($1, $2, '1', $3)", [teamId, team, agencyDay(agencyAt(0, 12))]);
  await sql("insert into shift_times (id, label, start_time, end_time) values ($1, $2, '06:00', '18:00')", [timeId, `6 AM to 6 PM ${agency.tag}`]);
  await sql("update users set shift_team_id = $2, shift_time_id = $3 where id = $1", [casey.id, teamId, timeId]);

  try {
    await test.step("Casey sees the shift check and asks for approval with a note", async () => {
      const page = await session(casey, { viewport: PHONE });
      await page.goto(`/jobs/${job.id}`);
      await expect(page.getByText(`You work ${team} 6 AM to 6 PM ${agency.tag} that day`)).toBeVisible();
      await expect(page.getByText("You can ask a coordinator to approve this.")).toBeVisible();
      await page.getByLabel("Note").fill("On leave that day");
      await page.getByRole("button", { name: "Request approval" }).click();
      await page.getByRole("dialog", { name: "Before you sign up" }).getByRole("button", { name: "Accept and request approval" }).click();
      await expect(page.getByText("Approval requested. You'll be told when a coordinator answers. The spot stays open to others until then.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Withdraw request" })).toBeVisible();
    });

    await test.step("the coordinator sees the request with the note on To-do and approves it", async () => {
      const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
      await coordinator.goto("/coordinate");
      const section = coordinator.getByRole("region", { name: /Sign-up requests/ });
      await expect(section).toContainText(`#${job.number}`);
      await expect(section).toContainText("Note: On leave that day");
      await section.getByRole("button", { name: `Approve, ${casey.name}` }).click();
      await expect(coordinator.getByRole("status")).toContainText("Signed up.");
    });

    await test.step("Casey is signed up", async () => {
      const page = await session(casey, { viewport: PHONE });
      await page.goto(`/jobs/${job.id}`);
      await expect(page.getByTestId("sign-up-state")).toHaveText("You are signed up for this detail.");
    });
  } finally {
    await sql("update users set shift_team_id = null, shift_time_id = null where id = $1", [casey.id]);
    await sql("delete from shift_teams where id = $1", [teamId]);
    await sql("delete from shift_times where id = $1", [timeId]);
  }
});

/**
 * Shift requests (owner decision 2026-12-03): a deputy asks for a shift from Profile, a coordinator approves it on
 * To-do, and the shift is set that day.
 */
test("a deputy requests a shift from Profile and a coordinator approves it", async ({ agency, session }) => {
  const riley = await agency.addDeputy(`Riley Brooks ${agency.tag}`);
  const team = `Bravo ${agency.tag}`;
  const time = `6 PM to 6 AM ${agency.tag}`;
  const teamId = uuidv7();
  const timeId = uuidv7();
  await sql("insert into shift_teams (id, name, cycle, anchor_date) values ($1, $2, '1', $3)", [teamId, team, agencyDay(agencyAt(0, 12))]);
  await sql("insert into shift_times (id, label, start_time, end_time) values ($1, $2, '18:00', '06:00')", [timeId, time]);

  try {
    await test.step("Riley asks for Bravo on Profile", async () => {
      const page = await session(riley, { viewport: PHONE });
      await page.goto("/profile#shift");
      await expect(page.getByText("No shift set.")).toBeVisible();
      const form = page.getByRole("form", { name: "Request a shift" });
      await form.getByLabel("Team").selectOption({ label: team });
      await form.getByLabel("Shift time").selectOption({ label: time });
      await form.getByLabel("Note").fill("Moving to nights");
      await form.getByRole("button", { name: "Request shift" }).click();
      await expect(page.getByText(`Requested: ${team}, ${time}`)).toBeVisible();
      await expect(page.getByRole("button", { name: "Withdraw request" })).toBeVisible();
    });

    await test.step("the coordinator approves it on To-do", async () => {
      const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
      await coordinator.goto("/coordinate");
      const section = coordinator.getByRole("region", { name: /Shift requests/ });
      await expect(section).toContainText(`${riley.name}: ${team} ${time}`);
      await expect(section).toContainText("Note: Moving to nights");
      await section.getByRole("button", { name: `Approve, ${riley.name}` }).click();
      await expect(coordinator.getByRole("status")).toContainText("Shift set.");
    });

    await test.step("Riley's Profile shows the new shift", async () => {
      const page = await session(riley, { viewport: PHONE });
      await page.goto("/profile#shift");
      await expect(page.getByText(`Your shift: ${team}, ${time}.`)).toBeVisible();
    });
  } finally {
    await sql("update users set shift_team_id = null, shift_time_id = null where id = $1", [riley.id]);
    await sql("delete from shift_requests where user_id = $1", [riley.id]);
    await sql("delete from shift_teams where id = $1", [teamId]);
    await sql("delete from shift_times where id = $1", [timeId]);
  }
});
