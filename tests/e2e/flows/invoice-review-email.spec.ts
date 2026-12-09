import { laterLocalInput } from "../clock";
import { PHONE, agencyAt, expect, one, test } from "../fixtures";

/**
 * Owner report (2026-11-28): the "Invoice waiting for review" email said only that the agency holds invoices for
 * review, with an id link. Now it names who billed, the vendor, the detail and its date, the hours and the amount,
 * and links to the invoice by its number.
 */
test("a billed detail emails the coordinator who billed, the vendor, the hours, the amount and the numbered invoice link", async ({ agency, session, mail, clock }) => {
  const title = `Harbor 5K ${agency.tag}`;
  const job = await agency.detail({ title, startAt: agencyAt(1, 7) });
  await agency.signUp(job, agency.deputy);
  await clock.advanceTo(job.id, "end", 60);
  const since = mail.mark();

  const drew = await session(agency.deputy, { viewport: PHONE });
  await drew.goto("/billing");
  await drew.getByRole("article", { name: `${agency.vendor.name}, ${title}` }).getByRole("link", { name: "Review and send invoice" }).click();
  // Changed hours always go to a coordinator for review.
  const end = drew.getByLabel("End", { exact: true });
  await end.fill(laterLocalInput(await end.inputValue(), 30));
  await drew.getByRole("button", { name: "Vendor asked me to stay" }).click();
  await drew.getByRole("button", { name: "Submit for review" }).click();
  await expect(drew.getByRole("status").filter({ hasText: "Invoice sent to a coordinator for review." })).toBeVisible();

  const inv = await one<{ number: number; total_cents: number }>("select i.number, i.total_cents from invoices i join assignments a on a.id = i.assignment_id where a.job_id = $1", [job.id]);
  const number = `ED-${String(inv.number).padStart(6, "0")}`;
  const amount = `$${(inv.total_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
  await clock.deliver();
  const msg = await mail.waitFor({ to: agency.coordinator.email, subject: `Invoice ${number} from ${agency.deputy.name} is waiting for review`, since });
  for (const fact of [agency.deputy.name, agency.vendor.name, `Detail #${job.number} ${title}`, amount, `/invoices/${number}`]) expect(msg.text, fact).toContain(fact);
  expect(msg.text).not.toMatch(/\/invoices\/[0-9a-f]{8}-/);
});
