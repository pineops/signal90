import { DESKTOP, PHONE, agencyAt, agencyDay, expect, sql, test } from "../fixtures";
import { dayText } from "@/domain/w9/w9";

/**
 * W-9s kept outside Signal 90: the agency names an address, a deputy without a W-9 is told to send it there (no
 * upload box), a coordinator records it as received on the person's account, and the deputy can sign up.
 */
test("W-9s kept outside: send to the agency address, recorded as received, then sign-up opens", async ({ agency, session }) => {
  const email = `w9.${agency.tag.toLowerCase()}@example.test`;
  const job = await agency.detail({ title: `Harbor regatta ${agency.tag}`, startAt: agencyAt(6, 9) });
  const kai = await agency.addDeputy(`Kai Lindqvist ${agency.tag}`, { w9: false });
  // Signed a few days ago in agency time: always in the past, whatever the day of the year.
  const signedOn = agencyDay(agencyAt(-3, 12));
  try {
    await test.step("an admin chooses Kept outside Signal 90 with the address people send their W-9 to", async () => {
      const admin = await session(agency.admin, { viewport: DESKTOP });
      await admin.goto("/admin/w9");
      await admin.getByLabel("Where people send their W-9").fill(email);
      await admin.getByRole("radio", { name: "Kept outside Signal 90", exact: true }).check();
      await admin.getByRole("button", { name: "Save choice" }).click();
      await expect(admin.getByRole("status").filter({ hasText: "W-9s are kept outside Signal 90." })).toHaveCount(1);
      await expect(admin.getByRole("radio", { name: "Kept outside Signal 90", exact: true })).toBeChecked();
      // Management's W-9s row says what the page is for while W-9s are kept outside.
      await admin.goto("/admin");
      await expect(admin.getByRole("main")).toContainText("Record W-9s received");
    });

    const deputy = await session(kai, { viewport: PHONE });
    await test.step("the deputy is told to send the W-9 to that address, and has no upload box", async () => {
      await deputy.goto(`/jobs/${job.id}`);
      await expect(deputy.getByText(`Your W-9 is not on file. Send it to ${email}`).first()).toBeVisible();
      await expect(deputy.getByRole("button", { name: "Sign up for Deputy Sheriff" })).toBeDisabled();
      await deputy.goto("/profile");
      const card = deputy.locator("#w9");
      await expect(card).toContainText(`Send your W-9 to ${email}. Your coordinator records it when it arrives.`);
      await expect(card).toContainText("Not on file");
      await expect(card.locator('input[type="file"]')).toHaveCount(0);
    });

    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await test.step("a coordinator records the W-9 as received on the person's account", async () => {
      await coordinator.goto(`/admin/users/${kai.id}#w9`);
      const card = coordinator.locator("#w9");
      await expect(card.locator('input[type="file"]')).toHaveCount(0);
      const form = card.getByRole("form", { name: "W-9 received" });
      await expect(form.getByLabel("Signed date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
      await form.getByLabel("Signed date").fill(signedOn);
      await form.getByRole("button", { name: "Save" }).click();
      await expect(coordinator.getByRole("status").filter({ hasText: "W-9 recorded as received. They were told." })).toHaveCount(1);
      await expect(card).toContainText(`Recorded as received by ${agency.coordinator.name}`);
      await expect(card).toContainText(`Signed ${dayText(signedOn)}`);
    });

    await test.step("the deputy sees it on file and can sign up now", async () => {
      await deputy.goto("/profile");
      await expect(deputy.locator("#w9")).toContainText(`On file, signed ${dayText(signedOn)}`);
      await deputy.goto(`/jobs/${job.id}`);
      await expect(deputy.getByText(/W-9 is not on file/)).toHaveCount(0);
      await deputy.getByRole("button", { name: "Sign up for Deputy Sheriff" }).click();
      await deputy.getByRole("dialog", { name: "Before you sign up" }).getByRole("button", { name: "Accept and sign up" }).click();
      await expect(deputy.getByRole("status").filter({ hasText: "You are signed up." })).toBeVisible();
    });

    await test.step("the coordinator removes the record with a reason; focus goes to the W-9 card's heading", async () => {
      const card = coordinator.locator("#w9");
      await card.getByRole("button", { name: "Remove record" }).click();
      await card.getByLabel("Reason").fill("Recorded for the wrong person");
      await card.getByRole("button", { name: "Remove record" }).click();
      await expect(coordinator.getByRole("status").filter({ hasText: "W-9 record removed. They were told why." })).toHaveCount(1);
      await expect(card).toContainText("Record removed: Recorded for the wrong person");
      await expect(card.getByRole("button", { name: "Remove record" })).toHaveCount(0);
      await expect(card.getByRole("heading", { name: "W-9", exact: true })).toBeFocused();
    });
  } finally {
    // Later specs rely on W-9s uploaded and reviewed in Signal 90.
    await agency.settings({ w9Enabled: true, w9Storage: "app" });
  }
});

/**
 * Kept outside Signal 90, the W-9 files stored before the switch: a coordinator downloads them all as one zip (each
 * file read audited), then deletes them after a confirmation. The W-9 records stay on file.
 */
test("W-9s kept outside: download all stored W-9s, then delete them and keep the records on file", async ({ agency, session }) => {
  // Uploads other flows left waiting for review would block the delete too; the specs run one at a time, so they are
  // settled here and only Remy's below blocks it.
  await sql("update w9s set status = 'rejected', reject_reason = 'Settled before the stored-file delete flow', reviewed_at = now() where current and status = 'pending'");
  const sky = await agency.addDeputy(`Sky Marlow ${agency.tag}`);
  // Someone who left with an upload still waiting for review: the To-do and review list leave inactive people out.
  const remy = await agency.addDeputy(`Remy Ostrander ${agency.tag}`);
  await sql("update w9s set status = 'pending', signed_on = null, reviewed_at = null where user_id = $1", [remy.id]);
  await sql("update users set active = false where id = $1", [remy.id]);
  try {
    await agency.settings({ w9Enabled: true, w9Storage: "outside", w9Email: `w9.${agency.tag.toLowerCase()}@example.test` });
    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await coordinator.goto("/admin/w9");
    const section = coordinator.getByRole("region", { name: /^Stored W-9 files/ });

    await test.step("an inactive person's waiting upload blocks the delete, is listed by name, and is reviewed from their account", async () => {
      const review = section.getByRole("link", { name: `Review W-9, ${remy.name} (inactive)` });
      await expect(review).toBeVisible();
      await section.getByRole("button", { name: "Delete stored W-9 files" }).click();
      await section.getByRole("form", { name: "Delete stored W-9 files" }).getByRole("checkbox", { name: "I opened the downloaded zip and it holds the W-9 files." }).check();
      await section.getByRole("form", { name: "Delete stored W-9 files" }).getByRole("button", { name: "Delete W-9 files" }).click();
      await expect(
        coordinator.getByRole("status").filter({ hasText: "1 uploaded W-9 waits for review. Approve or reject it first. It is listed under Stored W-9 files." }),
      ).toHaveCount(1);
      await section.getByRole("form", { name: "Delete stored W-9 files" }).getByRole("button", { name: "Cancel" }).click();
      await review.click();
      await coordinator.waitForURL(`**/admin/users/${remy.id}*`);
      const card = coordinator.locator("#w9");
      await card.getByRole("button", { name: "Approve", exact: true }).click();
      await card.getByRole("button", { name: "Approve W-9" }).click();
      await expect(coordinator.getByRole("status").filter({ hasText: "W-9 approved. They were told." })).toHaveCount(1);
      await coordinator.goto("/admin/w9");
      await expect(section.getByRole("link", { name: /^Review W-9/ })).toHaveCount(0);
    });

    await test.step("Download all W-9s gives one zip, and each file read is audited", async () => {
      const [download] = await Promise.all([coordinator.waitForEvent("download"), section.getByRole("link", { name: "Download all W-9s" }).click()]);
      expect(download.suggestedFilename()).toMatch(/^w9-files-\d{4}-\d{2}-\d{2}\.zip$/);
      const zip = await download.createReadStream().then(async (s) => {
        const chunks: Buffer[] = [];
        for await (const c of s) chunks.push(c as Buffer);
        return Buffer.concat(chunks);
      });
      // A zip starts with a local file header.
      expect(zip.readUInt32LE(0)).toBe(0x04034b50);
      expect(zip.includes(Buffer.from(`W-9 ${sky.name}, signed `))).toBe(true);
      const reads = await sql<{ n: string }>(
        "select count(*) as n from audit_log a join w9s w on w.id = a.entity_id where a.action = 'w9.read' and a.actor_user_id = $1 and w.user_id = $2",
        [agency.coordinator.id, sky.id],
      );
      expect(Number(reads[0].n)).toBe(1);
    });

    await test.step("Delete stored W-9 files asks first, with focus in the confirmation and back on Cancel", async () => {
      await section.getByRole("button", { name: "Delete stored W-9 files" }).click();
      const confirm = section.getByRole("form", { name: "Delete stored W-9 files" });
      await expect(confirm).toBeFocused();
      await expect(confirm).toContainText(/Delete \d+ W-9 files? from the server\? (They|It) cannot be brought back\./);
      // The server sees only that the zip was read to its end, so the person says they opened and checked it.
      await expect(confirm.getByRole("checkbox", { name: "I opened the downloaded zip and it holds the W-9 files." })).toHaveAttribute("required", "");
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(section.getByRole("button", { name: "Delete stored W-9 files" })).toBeFocused();
    });

    await test.step("deleting them is announced, the section goes, and the W-9 records stay on file", async () => {
      const [stored] = await sql<{ n: string }>("select count(*) as n from w9s w join files f on f.id = w.file_id where f.deleted_at is null");
      const n = Number(stored.n);
      await section.getByRole("button", { name: "Delete stored W-9 files" }).click();
      await section.getByRole("form", { name: "Delete stored W-9 files" }).getByRole("checkbox", { name: "I opened the downloaded zip and it holds the W-9 files." }).check();
      await section.getByRole("form", { name: "Delete stored W-9 files" }).getByRole("button", { name: "Delete W-9 files" }).click();
      await expect(coordinator.getByRole("status").filter({ hasText: `Deleted ${n} W-9 file${n === 1 ? "" : "s"}.` })).toHaveCount(1);
      await expect(section).toHaveCount(0);
      await expect(coordinator.getByRole("heading", { level: 1, name: "W-9s" })).toBeFocused();
      const [file] = await sql<{ deleted: boolean; status: string }>(
        "select f.deleted_at is not null as deleted, w.status from w9s w join files f on f.id = w.file_id where w.user_id = $1",
        [sky.id],
      );
      expect(file).toEqual({ deleted: true, status: "approved" });
      await coordinator.goto(`/admin/users/${sky.id}#w9`);
      const card = coordinator.locator("#w9");
      await expect(card).toContainText("File deleted");
      await expect(card).toContainText("Approved");
      await expect(card.getByRole("link", { name: /^Download/ })).toHaveCount(0);
    });
  } finally {
    // Later specs rely on W-9s uploaded and reviewed in Signal 90.
    await agency.settings({ w9Enabled: true, w9Storage: "app" });
  }
});
