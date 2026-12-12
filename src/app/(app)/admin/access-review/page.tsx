import type { Metadata } from "next";
import Link from "next/link";
import { withTx } from "@/ui/shell/request";
import { accessReviewOverview } from "@/domain/admin/views";
import { getSettings } from "@/domain/settings/settings";
import { agencyDayKey } from "@/domain/time/agency-time";
import { Card, CardTitle } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { Notice } from "@/ui/components/Notice";
import { PageTitle } from "../../_personnel/TabLinks";
import { dateLabel, plural } from "../../_personnel/format";
import { CountSection, Row, Rows } from "../../coordinate/_coordinator/ui";
import { saveSettingsAction } from "../_admin/actions";
import { SettingsForm } from "../_admin/forms";
import { ROLE_LABEL } from "../_admin/labels";
import { agencySettingsActor } from "../_admin/session";
import { GROUPS, groupValues } from "../_admin/settings-groups";
import { StartReview } from "./ReviewActions";
import { ReviewList, type ReviewRow } from "./ReviewList";
import { listRanks } from "@/domain/ranks/ranks";
import { listQualifications } from "@/domain/jobs/qualifications";
import { KEEP_STALE_DAYS } from "@/domain/users/access-review";
import { mayTouchRole } from "@/domain/users/users";
import { Button } from "@/ui/components/Button";
import { FormField, Select } from "@/ui/components/FormField";

export const metadata: Metadata = { title: "Access review" };

const lastSignIn = (at: Date | null) => (at ? `Last signed in ${dateLabel(at)}` : "Never signed in");
const DAY_MS = 86_400_000;

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type Pending = NonNullable<Awaited<ReturnType<typeof accessReviewOverview>>["open"]>["pending"][number];
type ReviewFilters = { role: string; rank: string; flag: string; signIn: string };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

function matches(p: Pending, f: ReviewFilters, now: Date): boolean {
  if (f.role && p.role !== f.role) return false;
  if (f.rank && (f.rank === "none" ? p.rankId !== null || p.role === "vendor" : p.rankId !== f.rank)) return false;
  if (f.flag && !p.flags.some((x) => x.id === f.flag)) return false;
  const stale = !p.lastSignInAt || now.getTime() - p.lastSignInAt.getTime() >= KEEP_STALE_DAYS * DAY_MS;
  if (f.signIn === "never") return !p.lastSignInAt;
  if (f.signIn === "stale") return stale;
  if (f.signIn === "recent") return !stale;
  return true;
}

function Choice({ label, name, value, options }: Readonly<{ label: string; name: string; value: string; options: Array<[string, string]> }>) {
  return (
    <FormField label={label}>
      <Select name={name} defaultValue={value}>
        <option value="">Any</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
    </FormField>
  );
}

/** The yearly check that every account should still exist: decide each one, then keep the report. */
export default async function AccessReviewPage({ searchParams }: Readonly<Props>) {
  const actor = await agencySettingsActor();
  const sp = await searchParams;
  const f: ReviewFilters = { role: one(sp.role), rank: one(sp.rank), flag: one(sp.flag), signIn: one(sp.signIn) };
  const { review, settings, ranks, flags } = await withTx(async (tx) => ({
    review: await accessReviewOverview(actor, tx),
    settings: await getSettings(tx),
    ranks: (await listRanks(tx)).filter((r) => r.active),
    flags: (await listQualifications(actor, tx)).filter((q) => q.active),
  }));
  const now = new Date();
  const open = review.open;
  const shown = open ? open.pending.filter((p) => matches(p, f, now)) : [];
  const rankOptions = ranks.map((r) => ({ id: r.id, name: r.name }));
  const flagOptions = flags.map((q) => ({ id: q.id, name: q.name }));
  const rows: ReviewRow[] = shown.map((p) => ({
    itemId: p.itemId,
    userId: p.userId,
    name: p.name,
    email: p.email,
    roleLabel: ROLE_LABEL[p.role],
    vendor: p.role === "vendor",
    rankName: p.rankName,
    flags: p.flags,
    lastSignIn: lastSignIn(p.lastSignInAt),
    canDeactivate: mayTouchRole(actor, p.role),
    access:
      p.role === "vendor" || !mayTouchRole(actor, p.role)
        ? undefined
        : {
            role: p.role,
            rankId: p.rankId ?? "",
            flagIds: p.flags.map((x) => x.id),
            ranks: rankOptions,
            // Flags the person holds stay listed even when turned off, so they can be removed.
            flags: [...flagOptions, ...p.flags.filter((x) => !flagOptions.some((o) => o.id === x.id))],
            canAdmin: actor.role === "admin",
          },
  }));
  const group = GROUPS["access-review"];
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="Confirm every account still needs access. Starts on its own on the review date.">Access review</PageTitle>
      {open ? (
        <>
          <Card tone={open.dueAt < now ? "danger" : "default"}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <CardTitle>Review started {dateLabel(open.startedAt)}</CardTitle>
              <Link href={`/admin/access-review/${open.id}`}>Report</Link>
            </div>
            <p className="m-0">
              <span data-numeric className="font-semibold">
                {open.decided} of {open.total}
              </span>{" "}
              accounts decided. {open.dueAt < now ? `It was due ${dateLabel(open.dueAt)}.` : `Due ${dateLabel(open.dueAt)}.`}
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
              <div className="h-full bg-accent" style={{ width: `${open.total ? Math.round((open.decided / open.total) * 100) : 0}%` }} />
            </div>
          </Card>
          <CountSection title="Still to decide" count={open.pending.length}>
            <form action="/admin/access-review" className="grid items-end gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-2 lg:grid-cols-5 md:rounded-2xl">
              <Choice label="Role" name="role" value={f.role} options={Object.entries(ROLE_LABEL)} />
              <Choice label="Rank" name="rank" value={f.rank} options={[...rankOptions.map((r): [string, string] => [r.id, r.name]), ["none", "No rank"]]} />
              <Choice label="Special flag" name="flag" value={f.flag} options={flagOptions.map((q) => [q.id, q.name])} />
              <Choice label="Last sign-in" name="signIn" value={f.signIn} options={[["recent", `Within ${KEEP_STALE_DAYS} days`], ["stale", `${KEEP_STALE_DAYS} days or more, or never`], ["never", "Never signed in"]]} />
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit">Show</Button>
                <Link href="/admin/access-review" className="inline-flex min-h-11 items-center text-sm font-semibold">
                  Reset
                </Link>
              </div>
            </form>
            <ReviewList rows={rows} allIds={open.pending.map((p) => p.itemId)} today={agencyDayKey(now)} />
          </CountSection>
        </>
      ) : (
        <Card>
          <CardTitle>No review open</CardTitle>
          <p className="m-0 max-w-[70ch] text-muted">Starting one now lists every active account, vendor logins included. You have 30 days to decide each one.</p>
          <StartReview />
        </Card>
      )}
      <div className="grid items-start gap-4.5 md:grid-cols-2">
        <CountSection title="Earlier reviews" count={review.past.length}>
          {review.past.length ? (
            <Rows>
              {review.past.map((r) => (
                <Row key={r.id} title={`Started ${dateLabel(r.startedAt)}`} href={`/admin/access-review/${r.id}`} meta={`Finished ${r.completedAt ? dateLabel(r.completedAt) : ""}. ${plural(r.total, "account")}`} />
              ))}
            </Rows>
          ) : (
            <Card pad={false}>
              <EmptyState title="No finished reviews">Each finished review keeps a report here.</EmptyState>
            </Card>
          )}
        </CountSection>
        <CountSection title="Schedule">
          <Card>
            <SettingsForm slug={group.slug} fields={group.fields} initial={groupValues(group, settings)} save={saveSettingsAction} saveLabel={group.save} />
            {!open ? <Notice tone="info">The next review starts on its own on the review date.</Notice> : null}
          </Card>
        </CountSection>
      </div>
    </div>
  );
}
