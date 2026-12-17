import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSettings } from "@/domain/settings/settings";
import { APP_VERSION, dateText, loadNotes } from "@/domain/whats-new/notes";
import { canSeeWhatsNew, isNewSince, markWhatsNewSeen, whatsNewSeen } from "@/domain/whats-new/seen";
import { Card } from "@/ui/components/Card";
import { Icon } from "@/ui/icons";
import { loadShell } from "@/ui/shell/load-shell";
import { withTx } from "@/ui/shell/request";
import { NoteSections } from "./NoteSections";

export const metadata: Metadata = { title: "What's new" };

/**
 * What's new (owner decisions 2026-12-02): every update, newest first, each with its version and date. Updates newer
 * than the one the person last saw are marked; opening the page records this version as seen, so links to it never
 * prefetch. Vendors never see it, deputies only while the agency switch is on, and nobody in training. Since 0.25.0
 * an update's notes may be split into role sections (owner decision 2026-12-16); everyone here sees every section.
 */
export default async function WhatsNewPage() {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  const { actor, mode } = shell;
  const seen = await withTx(async (tx) => {
    if (!canSeeWhatsNew(actor.role, await getSettings(tx), mode)) return undefined;
    const before = await whatsNewSeen(actor, tx);
    await markWhatsNewSeen(actor, tx);
    return before;
  });
  if (seen === undefined) notFound();
  const notes = await loadNotes();

  return (
    <div className="flex flex-col gap-4">
      <Link href="/help" className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-semibold">
        <Icon name="chevronLeft" size={18} />
        Help
      </Link>
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-bold md:text-3xl">What&apos;s new</h1>
        <p className="m-0 max-w-[70ch] text-muted" data-numeric>
          You&apos;re on version {APP_VERSION}. Updates you haven&apos;t seen are marked new.
        </p>
      </div>
      <ol className="m-0 flex max-w-180 list-plain flex-col gap-3 p-0">
        {notes.map((n) => {
          const fresh = isNewSince(n.version, seen);
          return (
            <li key={n.version} data-version={n.version}>
              <Card as="section" aria-label={`Version ${n.version}`} tone={fresh ? "accent" : "default"}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 className="m-0 text-title font-semibold" data-numeric>
                    Version {n.version}
                  </h2>
                  <span className="text-sm text-muted">{dateText(n.date)}</span>
                  {fresh ? <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-link">New since your last visit</span> : null}
                </div>
                <NoteSections sections={n.sections} />
              </Card>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
