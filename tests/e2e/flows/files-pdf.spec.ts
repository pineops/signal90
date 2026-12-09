import { DESKTOP, agencyAt, expect, pdf, test } from "../fixtures";

/**
 * Management, Files: a PDF opens in the app's own viewer, so it shows whatever the browser's built-in PDF viewer
 * makes of a sandboxed page (final review, 2026-12-07).
 */
test("a PDF opened from Management, Files shows in the app's viewer", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Pier lighting ${agency.tag}`, startAt: agencyAt(6, 9), hours: 5, opsPlanRequired: true });
  const admin = await session(agency.admin, { viewport: DESKTOP });
  await admin.goto(`/jobs/${job.id}?tab=manage`);
  await admin.getByLabel("Ops plan file").setInputFiles(pdf(`Pier plan ${agency.tag}`));
  await admin.getByRole("button", { name: "Add as agreed" }).click();
  await admin.getByLabel("Approval note").fill("Approved by the Captain by email");
  await admin.getByRole("button", { name: "Add as agreed" }).click();
  await expect(admin.getByRole("status").filter({ hasText: "Ops plan added as agreed." })).toBeVisible();

  await admin.goto("/admin/files?type=ops_plan");
  const link = admin.getByRole("link", { name: new RegExp(`pier-plan-${agency.tag.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`) });
  await expect(link).toHaveAttribute("href", /^\/admin\/files\/[0-9a-f-]{36}$/);
  await expect(link).toHaveAttribute("target", "_blank");
  await admin.goto((await link.getAttribute("href"))!);
  await expect(admin.getByRole("heading", { level: 1 })).toContainText("pier-plan-");
  await expect(admin.getByTestId("pdf-viewer")).toHaveAttribute("data-state", "ready");
});
