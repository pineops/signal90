import { DESKTOP, PHONE, expect, one, test } from "../fixtures";

/**
 * Owner report (2026-11-28): a turned-off account still got a working password reset link. Now Forgot password
 * answers a turned-off account exactly as it answers an unknown address and sends nothing, a link sent before the
 * account was turned off no longer works, and the refused request is in the audit log as a system entry.
 */
test("a turned-off account gets no reset email, and an earlier link stops working", async ({ agency, session, mail, browser }) => {
  const leaver = await agency.addDeputy(`Rowan Hale ${agency.tag}`);
  const visitor = await browser.newPage({ viewport: PHONE });
  const forgot = async (email: string) => {
    await visitor.goto("/forgot-password");
    await visitor.getByLabel("Email").fill(email);
    await visitor.getByRole("button", { name: "Email me a reset link" }).click();
    const answer = visitor.getByRole("status");
    await expect(answer).toContainText("If an account uses that email");
    return (await answer.textContent())?.trim();
  };

  const link = await test.step("while the account is on, Forgot password emails a link", async () => {
    const since = mail.mark();
    await forgot(leaver.email);
    const msg = await mail.waitFor({ to: leaver.email, subject: "Reset your password", since });
    const url = /https?:\/\/\S+\/api\/auth\/reset-password\/[A-Za-z0-9_-]+\?callbackURL=\S+/.exec(msg.text)?.[0];
    expect(url, "a reset link in the email").toBeTruthy();
    return url!;
  });

  await test.step("a coordinator turns the account off", async () => {
    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await coordinator.goto(`/admin/users/${leaver.id}`);
    await coordinator.getByRole("button", { name: "Deactivate user" }).click();
    await coordinator.getByLabel("Reason").fill("Left the agency");
    await coordinator.getByRole("button", { name: "Review checklist" }).click();
    await coordinator.getByRole("button", { name: "Turn off account" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: "Account turned off." })).toBeVisible();
  });

  await test.step("the link sent before no longer works", async () => {
    await visitor.goto(link);
    await expect(visitor.getByText("This reset link is not valid or has expired.")).toBeVisible();
    await expect(visitor.getByLabel("New password")).toHaveCount(0);
  });

  await test.step("Forgot password answers as for an unknown address and sends nothing; the refusal is audited", async () => {
    const since = mail.mark();
    const known = await forgot(leaver.email);
    const unknown = await forgot(`nobody.${agency.tag.toLowerCase()}@flow.test`);
    expect(known).toBe(unknown);
    await expect
      .poll(async () => (await one<{ n: string }>("select count(*) as n from audit_log where action = 'auth.password_reset_blocked' and entity_id = $1", [leaver.id])).n)
      .toBe("1");
    await visitor.waitForTimeout(1_500);
    expect(mail.find({ to: leaver.email, since })).toEqual([]);
  });
  await visitor.close();
});
