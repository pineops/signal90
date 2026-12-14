import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { getActor } from "@/domain/auth/session";
import { accessibilityContact } from "@/domain/settings/settings";
import { AuthShell } from "@/ui/shell/AuthShell";
import { loadLogo, loadSettings } from "../settings";
import { AgencyTimeZone } from "@/ui/shell/AgencyTimeZone";
import { SessionWarning } from "@/ui/shell/SessionWarning";
import { ReportForm } from "./report-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Accessibility" };

/** When the statement was last reviewed against the app. */
const REVIEWED = "December 13, 2026";

/**
 * The accessibility statement: the standard Signal 90 aims for, what is known not to meet it, and how to report a
 * problem. Signed-in people get a report form; anyone else, the contact email (no open form to fill with spam).
 */
export default async function AccessibilityPage({ searchParams }: Readonly<{ searchParams: Promise<{ from?: string | string[] }> }>) {
  const settings = await loadSettings();
  const logo = await loadLogo();
  const actor = await getActor(await headers());
  const contact = accessibilityContact(settings);
  const from = (await searchParams).from;
  const mail = contact ? <a href={`mailto:${contact}`}>{contact}</a> : "the agency";
  return (
    <AuthShell agencyName={settings.agency.name} logo={logo} title="Accessibility" footer={<Link href="/">Back to Signal 90</Link>} accessibilityLink={false}>
      <section aria-labelledby="a11y-standard" className="flex flex-col gap-2">
        <h2 id="a11y-standard" className="m-0 text-base font-semibold">
          Standard
        </h2>
        <p className="m-0">Signal 90 aims to meet WCAG 2.1 Level AA.</p>
      </section>
      <section aria-labelledby="a11y-limits" className="flex flex-col gap-2">
        <h2 id="a11y-limits" className="m-0 text-base font-semibold">
          Known limitations
        </h2>
        <p className="m-0">W-9s attached to quotes are pictures of each deputy&apos;s signed form, so a screen reader reads only a description of each page.</p>
        <p className="m-0">Files people upload, such as contracts and ops plans, are shown as they were provided.</p>
      </section>
      <section aria-labelledby="a11y-report" className="flex flex-col gap-3">
        <h2 id="a11y-report" className="m-0 text-base font-semibold">
          How to report a problem
        </h2>
        {actor ? (
          <>
            <p className="m-0">Tell us what got in your way below, or email {mail}.</p>
            <ReportForm from={typeof from === "string" ? from.slice(0, 300) : ""} />
            {/* Outside the app's layout, so the sign-out warning (in the agency's time zone) is mounted here. */}
            <AgencyTimeZone zone={settings.agencyTimeZone}>
              <SessionWarning />
            </AgencyTimeZone>
          </>
        ) : (
          <p className="m-0">Email {mail}, or sign in and use the form on this page.</p>
        )}
      </section>
      <section aria-labelledby="a11y-reviewed" className="flex flex-col gap-2">
        <h2 id="a11y-reviewed" className="m-0 text-base font-semibold">
          Reviewed
        </h2>
        <p className="m-0">{REVIEWED}</p>
      </section>
    </AuthShell>
  );
}
