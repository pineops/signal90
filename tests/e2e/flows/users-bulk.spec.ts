import { DESKTOP, PHONE, expect, one, sql, test } from "../fixtures";

/**
 * Owner request (2026-11-28): the Users list shows each account's health and changes many people at once; a
 * person's page shows the mailing address and sends a password reset; the access review keeps many accounts at once
 * and reviews rank and flags.
 */
test("users: filter W-9 Missing, add Motors to five, see the address, send a reset; access review by flag and Keep all", async ({ agency, session, mail, clock }) => {
  const names = ["Avery", "Blake", "Casey", "Devon", "Emery"].map((n) => `${n} Nowell ${agency.tag}`);
  const people: Awaited<ReturnType<typeof agency.addDeputy>>[] = [];
  for (const n of names) people.push(await agency.addDeputy(n, { w9: false }));
  await sql("update users set mailing_address = '12 Gulf Ave, Bayside, FL 32400' where id = $1", [people[0].id]);
  const coordinator = await session(agency.coordinator, { viewport: DESKTOP });

  await test.step("filter W-9 Missing, select the five, add Motors", async () => {
    await coordinator.goto(`/admin/users?q=${agency.tag.toLowerCase()}&f=1`);
    await coordinator.getByText("Filters", { exact: true }).click();
    await coordinator.getByLabel("W-9").selectOption("missing");
    await coordinator.getByRole("button", { name: "Apply filters" }).click();
    await expect(coordinator).toHaveURL(/w9=missing/);
    const table = coordinator.getByRole("table", { name: "Users" });
    await expect(table.getByRole("row")).toHaveCount(6);
    await expect(table.getByRole("row").filter({ hasText: names[1] })).toContainText("Missing");
    await coordinator.getByLabel("Select all on this page").check();
    await expect(coordinator.getByText("5 selected")).toBeVisible();
    await coordinator.getByRole("button", { name: "Change selected" }).click();
    const bar = coordinator.locator("div").filter({ has: coordinator.getByRole("heading", { name: "Change 5 people" }) }).last();
    await bar.getByLabel("Change", { exact: true }).selectOption("flag_add");
    await bar.getByLabel("Special flag").selectOption({ label: "Motors" });
    await coordinator.getByRole("button", { name: "Review change" }).click();
    await expect(coordinator.getByText("Will change (5)")).toBeVisible();
    await coordinator.getByRole("button", { name: "Change 5 people" }).click();
    await expect(coordinator.getByRole("heading", { name: "Add Motors: done" })).toBeVisible();
    for (const p of people) {
      const held = await one<{ n: number }>("select count(*)::int as n from user_qualifications uq join qualifications q on q.id = uq.qualification_id where uq.user_id = $1 and q.name = 'Motors' and uq.revoked_at is null", [p.id]);
      expect(held.n, p.name).toBe(1);
    }
    const audit = await sql<{ bulk: string }>("select after->>'bulkId' as bulk from audit_log where action = 'user.qualification_grant' and entity_id = any($1)", [people.map((p) => p.id)]);
    expect(audit).toHaveLength(5);
    expect(new Set(audit.map((a) => a.bulk)).size).toBe(1);
    await coordinator.reload();
    await expect(coordinator.getByRole("table", { name: "Users" }).getByRole("row").filter({ hasText: names[0] })).toContainText("Motors");
  });

  await test.step("a person's page shows the mailing address with its status, and sends a password reset", async () => {
    await coordinator.goto(`/admin/users/${people[0].id}`);
    await expect(coordinator.getByRole("main")).toContainText("12 Gulf Ave, Bayside, FL 32400");
    await expect(coordinator.getByRole("main")).toContainText("On file");
    const since = mail.mark();
    await coordinator.getByRole("button", { name: "Reset password" }).click();
    await coordinator.getByRole("button", { name: "Send reset email" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: `Password reset email sent to ${people[0].email}` })).toBeVisible();
    // Queued like every other email: the worker sends it.
    await clock.deliver();
    const msg = await mail.waitFor({ to: people[0].email, subject: "Reset your password", since });
    expect(msg.text).toMatch(/\/api\/auth\/reset-password\/[\w-]+\?callbackURL=/);
  });

  await test.step("access review: filter by K9, remove the flag from one, keep the rest", async () => {
    const k9 = [await agency.addDeputy(`Kai Handler ${agency.tag}`, { flags: ["K9"] }), await agency.addDeputy(`Lane Handler ${agency.tag}`, { flags: ["K9"] })];
    await sql("update users set last_sign_in_at = now() where id = any($1)", [k9.map((p) => p.id)]);
    await coordinator.goto("/admin/access-review");
    await coordinator.getByRole("button", { name: "Start access review" }).click();
    await expect(coordinator.getByRole("status")).toContainText("Access review started.");
    const flagId = (await one<{ id: string }>("select id from qualifications where name = 'K9'")).id;
    await coordinator.goto(`/admin/access-review?flag=${flagId}`);
    const list = coordinator.getByRole("list", { name: "Still to decide" });
    await expect(list.getByRole("listitem").filter({ hasText: "Kai Handler" })).toContainText("K9");
    await list.getByRole("listitem").filter({ hasText: `Kai Handler ${agency.tag}` }).getByRole("button", { name: /^Needs change/ }).click();
    await coordinator.getByRole("group", { name: "Special flags" }).getByLabel("K9").uncheck();
    await coordinator.getByLabel("Reason").fill("Dog retired");
    await coordinator.getByRole("button", { name: "Save change" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: "Changed and recorded." })).toBeVisible();
    await expect(list.getByText(`Kai Handler ${agency.tag}`)).toHaveCount(0);
    expect((await one<{ n: number }>("select count(*)::int as n from user_qualifications where user_id = $1 and revoked_at is null", [k9[0].id])).n).toBe(0);
    // Keep the rest of the K9 accounts shown.
    await coordinator.getByLabel("Select all shown").check();
    await coordinator.getByRole("button", { name: "Keep selected" }).click();
    await coordinator.getByRole("button", { name: /^Keep \d+ accounts?$/ }).click();
    await expect(list.getByText(`Lane Handler ${agency.tag}`)).toHaveCount(0);
    const kept = await one<{ snapshot: { flags: string[] } }>("select i.snapshot from access_review_items i where i.user_id = $1", [k9[1].id]);
    expect(kept.snapshot.flags).toContain("K9");
  });

  await test.step("Keep all remaining, including the accounts it leaves out, clears the list", async () => {
    await coordinator.goto("/admin/access-review");
    await coordinator.getByRole("button", { name: "Keep all remaining" }).click();
    const leftOut = coordinator.getByRole("group", { name: /^Left out/ });
    await expect(leftOut).toBeVisible();
    await expect(leftOut).toContainText("An account nobody uses is an easy way in for someone who should not have access.");
    for (const box of await leftOut.getByRole("checkbox").all()) await box.check();
    await coordinator.getByRole("button", { name: /^Keep \d+ accounts?$/ }).click();
    await expect(coordinator.getByRole("heading", { name: "No review open" })).toBeVisible();
  });

  await test.step("the report shows rank and flags and the change made", async () => {
    await coordinator.setViewportSize(PHONE);
    await coordinator.goto("/admin/access-review");
    await coordinator.getByRole("link", { name: /^Started / }).first().click();
    await expect(coordinator.getByRole("table", { name: "Changes made during the review" })).toContainText("Dog retired");
  });
});

test("users: a bulk preview that answers after the change was edited is dropped, and Change applies the change shown", async ({ agency, session }) => {
  const p = await agency.addDeputy(`Fay Nowell ${agency.tag}`);
  const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
  await coordinator.goto(`/admin/users?q=${agency.tag.toLowerCase()}`);
  await coordinator.getByRole("table", { name: "Users" }).getByLabel(`Select ${p.name}`).check();
  await coordinator.getByRole("button", { name: "Change selected" }).click();
  const bar = coordinator.locator("div").filter({ has: coordinator.getByRole("heading", { name: "Change 1 person" }) }).last();
  await bar.getByLabel("Change", { exact: true }).selectOption("flag_add");
  await bar.getByLabel("Special flag").selectOption({ label: "Motors" });

  // Hold the first preview's answer until the change has been edited.
  let hold = true;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await coordinator.route("**/admin/users**", async (route) => {
    if (hold && route.request().method() === "POST" && route.request().headers()["next-action"]) {
      hold = false;
      await held;
    }
    await route.continue();
  });
  const answered = coordinator.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
  await bar.getByRole("button", { name: "Review change" }).click();
  await bar.getByLabel("Special flag").selectOption({ label: "K9" });
  release();
  await answered;
  await expect(bar.getByText("Will change (1)")).toHaveCount(0);

  await bar.getByRole("button", { name: "Review change" }).click();
  await expect(bar.getByText("Will change (1)")).toBeVisible();
  await expect(bar).toContainText("K9");
  await bar.getByRole("button", { name: "Change 1 person" }).click();
  await expect(coordinator.getByRole("heading", { name: /: done$/ })).toBeVisible();
  const held2 = await sql<{ name: string }>("select q.name from user_qualifications uq join qualifications q on q.id = uq.qualification_id where uq.user_id = $1 and uq.revoked_at is null", [p.id]);
  expect(held2.map((r) => r.name)).toEqual(["K9"]);
});
