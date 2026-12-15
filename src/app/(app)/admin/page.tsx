import type { Metadata } from "next";
import { withTx } from "@/ui/shell/request";
import { accessReviewOverview, flagOverview, userDirectory } from "@/domain/admin/views";
import { listSeasons } from "@/domain/caps/seasons";
import { listJobTypes, listNotePresets, listPaymentMethods, listPositionTypes, listVendorTypes } from "@/domain/jobs/job-types";
import { ladderHighestFirst, listRanks } from "@/domain/ranks/ranks";
import { getSettings } from "@/domain/settings/settings";
import { listIpBlocks } from "@/domain/auth/ip-block";
import { listReports } from "@/domain/accessibility/reports";
import { listShiftSetup } from "@/domain/shifts/manage";
import { emailConfigProblem } from "@/lib/email/provider";
import { Chip } from "@/ui/components/Chip";
import { PageTitle } from "../_personnel/TabLinks";
import { hhmmText, hoursText, plural } from "../_personnel/format";
import { CountSection, Row, Rows } from "../coordinate/_coordinator/ui";
import { managementActor } from "./_admin/session";
import { listW9Requests } from "@/domain/w9/requests";
import { w9Mode, type W9Mode } from "@/domain/w9/in-use";
import { pendingW9Reviews } from "@/domain/w9/w9";
import { PROVIDER_LABEL } from "./system/labels";
import { reminderSummary } from "@/domain/jobs/reminder-choices";
import { isAgencyStaff } from "@/domain/auth/roles";
import { offSwitchCount } from "@/domain/notifications/off-switches";
import type { Actor } from "@/domain/actor";
import type { Tx } from "@/db/client";

export const metadata: Metadata = { title: "Management" };

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Link = { title: string; href: string; meta: string; flag?: React.ReactNode };

/** "3 job types", or "None yet". */
const countMeta = (n: number, one: string) => (n ? plural(n, one) : "None yet");

function usersMeta(active: number, suspended: number): string {
  const held = suspended ? `, ${suspended} suspended` : "";
  return `${plural(active, "active account")}${held}`;
}

function ranksMeta(ladder: string[], outside: string[]): string {
  const rest = outside.length ? `. Outside the ladder: ${outside.join(", ")}` : "";
  return `${ladder.join(", ")}${rest}`;
}

/** "Detail reminders 72 and 24 hours before. Billing lock on". */
function remindersMeta(hours: number[], billingLock: boolean): string {
  return `Detail reminders ${hours.length ? reminderSummary(hours) : "off"}. Billing lock ${billingLock ? "on" : "off"}`;
}

function Group({ title, links }: Readonly<{ title: string; links: Link[] }>) {
  return (
    <CountSection title={title}>
      <Rows>
        {links.map((l) => (
          <Row key={l.href} title={l.title} href={l.href} meta={l.meta} actions={l.flag} />
        ))}
      </Rows>
    </CountSection>
  );
}

/** "2 addresses blocked after failed sign-ins", or none. */
const blockedMeta = (n: number) => (n ? `${plural(n, "address", "addresses")} blocked after failed sign-ins` : "No address is blocked");

/** The W-9s tile, only for an agency that uses W-9s, uploaded in Signal 90 or kept outside it (where they are recorded as received). */
function w9Links(mode: W9Mode, w9: { pending: number; open: number }): Link[] {
  if (mode === "off") return [];
  const outside = mode === "outside";
  let meta = outside ? "Record W-9s received and ask for new ones" : "Review W-9s and ask for new ones";
  if (w9.open) meta = `${plural(w9.open, "open request")}. ${outside ? "Record W-9s received" : "Ask for new W-9s"}`;
  return [
    {
      title: "W-9s",
      href: "/admin/w9",
      meta,
      flag: w9.pending ? <Chip tone="attention">{w9.pending} to review</Chip> : undefined,
    },
  ];
}

/** The System, Email row: not set up, paused, or the provider it sends with. */
function emailLink(problem: ReturnType<typeof emailConfigProblem>, email: Awaited<ReturnType<typeof getSettings>>["email"]): Link {
  const link = { title: "Email", href: "/admin/system/email" };
  if (problem) return { ...link, meta: `Not ready: set ${problem.what}`, flag: <Chip tone="danger">Not set up</Chip> };
  if (email.paused) return { ...link, meta: "Paused: only sign-in email goes out", flag: <Chip tone="warning">Paused</Chip> };
  return { ...link, meta: `${PROVIDER_LABEL[email.provider]}, sending as ${email.from}`, flag: <Chip tone="success">Ready</Chip> };
}

/** The W-9 counts the W-9s tile shows: waiting for review, and open requests not yet past due. */
async function w9Counts(actor: Actor, tx: Tx): Promise<{ pending: number; open: number }> {
  return { pending: (await pendingW9Reviews(tx)).length, open: (await listW9Requests(actor, tx)).filter((r) => !r.overdue && r.counts.done < r.total).length };
}

/** The Users and Special flags tiles, shared by both views. */
function peopleLinks(users: Awaited<ReturnType<typeof userDirectory>>, flags: Awaited<ReturnType<typeof flagOverview>>): { users: Link; flags: Link } {
  const active = users.filter((u) => u.active);
  return {
    users: { title: "Users", href: "/admin/users", meta: usersMeta(active.length, active.filter((u) => u.suspended).length) },
    flags: {
      title: "Special flags",
      href: "/admin/flags",
      meta: plural(flags.flags.filter((f) => f.active).length, "flag"),
      flag: flags.requests.length ? <Chip tone="attention">{plural(flags.requests.length, "request")} waiting</Chip> : undefined,
    },
  };
}

const OPS_PLANS: Link = { title: "Ops plans", href: "/coordinate/ops-plans", meta: "Plans overdue or waiting for review, and the library of past plans" };

/**
 * An assistant coordinator's Management page (owner decision 3): only the pages they use for their work, with only
 * the data those tiles need.
 */
async function AssistantManagement({ actor }: Readonly<{ actor: Actor }>) {
  const data = await withTx(async (tx) => ({
    settings: await getSettings(tx),
    users: await userDirectory(actor, tx),
    flags: await flagOverview(actor, tx),
    w9: await w9Counts(actor, tx),
    presets: (await listNotePresets(actor, tx)).filter((r) => r.active).length,
  }));
  const people = peopleLinks(data.users, data.flags);
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="People and records you look after. Every change is kept in the audit log.">Management</PageTitle>
      <div className="grid items-start gap-6 md:grid-cols-2">
        <Group
          title="People and records"
          links={[
            people.users,
            people.flags,
            ...w9Links(w9Mode(data.settings), data.w9),
            { title: "Note presets", href: "/admin/note-presets", meta: countMeta(data.presets, "preset") },
            OPS_PLANS,
          ]}
        />
      </div>
    </div>
  );
}

/** Every rule, list and person the agency manages, each with its current state in one line. */
export default async function ManagementPage() {
  const actor = await managementActor();
  if (!isAgencyStaff(actor.role)) return <AssistantManagement actor={actor} />;
  const data = await withTx(async (tx) => ({
    settings: await getSettings(tx),
    users: await userDirectory(actor, tx),
    flags: await flagOverview(actor, tx),
    review: await accessReviewOverview(actor, tx),
    ranks: await listRanks(tx),
    w9: await w9Counts(actor, tx),
    seasons: await listSeasons(actor, tx),
    counts: {
      positions: (await listPositionTypes(actor, tx)).filter((r) => r.active).length,
      jobTypes: (await listJobTypes(actor, tx)).filter((r) => r.active).length,
      vendorTypes: (await listVendorTypes(actor, tx)).filter((r) => r.active).length,
      paymentMethods: (await listPaymentMethods(actor, tx)).filter((r) => r.active).length,
      presets: (await listNotePresets(actor, tx)).filter((r) => r.active).length,
      // The agency's own teams: the built-in Flexible team is on every install.
      shiftTeams: (await listShiftSetup(actor, tx)).teams.filter((t) => !t.flexible).length,
      blocked: actor.role === "admin" ? (await listIpBlocks(actor, tx)).length : 0,
      newReports: actor.role === "admin" ? (await listReports(actor, tx)).filter((r) => r.status === "new").length : 0,
    },
  }));
  const { settings: s, users, flags, review, ranks, seasons, counts, w9 } = data;
  const people = peopleLinks(users, flags);
  const ladder = ladderHighestFirst(ranks).filter((r) => r.active).map((r) => r.name);
  const outside = ranks.filter((r) => r.active && !r.inLadder).map((r) => r.name);
  const reviewers = s.opsPlanReviewerUserIds.length;
  const offSwitches = offSwitchCount(s.notificationChannels);
  const emailProblem = emailConfigProblem(s.email);
  const [mm, dd] = s.accessReviewMonthDay.split("-").map(Number);
  const reviewDate = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(Date.UTC(2024, mm - 1, dd)));
  const capText = (m: number | null) => (m === null ? "no week cap" : `${hoursText(m)} a week`);

  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="Rules, lists and people for the whole agency. Every change is kept in the audit log.">Management</PageTitle>
      <div className="grid items-start gap-6 md:grid-cols-2">
        <div className="flex flex-col gap-6">
          <Group
            title="People"
            links={[
              people.users,
              { title: "Ranks", href: "/admin/ranks", meta: ranksMeta(ladder, outside) },
              people.flags,
              ...w9Links(w9Mode(s), w9),
              {
                title: "Access review",
                href: "/admin/access-review",
                meta: review.open ? `Open: ${review.open.decided} of ${review.open.total} decided` : `Next on ${reviewDate}, every ${plural(s.accessReviewEveryMonths, "month")}`,
                flag: review.open ? <Chip tone="attention">In progress</Chip> : undefined,
              },
            ]}
          />
          <Group
            title="Sign-up rules"
            links={[
              {
                title: "Seasons and caps",
                href: "/admin/seasons",
                meta: seasons.length ? seasons.map((x) => `${x.name}: ${capText(x.weekCapMinutes)}`).join(". ") : "No seasons, so no hour caps apply",
              },
              { title: "Release", href: "/admin/settings/release", meta: `The ${ordinal(s.releaseDayOfMonth)} of the month before, at ${hhmmText(s.releaseTime)}${s.seniorityReleaseEnabled ? ". Earlier by years of service" : ""}` },
              { title: "Sign-up", href: "/admin/settings/signup", meta: `Weeks start on ${WEEKDAYS[s.weekStartsOn]}. Rolling cap over ${s.rollingCapWindowHours} hours` },
              { title: "Vendor limits", href: "/admin/settings/vendors", meta: `Requests need ${s.vendorMinNoticeHours} hours notice` },
              { title: "Ops plan review", href: "/admin/settings/ops-plans", meta: reviewers ? plural(reviewers, "reviewer") : "No reviewers chosen" },
            ]}
          />
          <Group
            title="Billing"
            links={[
              { title: "Billing and invoices", href: "/admin/settings/billing", meta: `Minimum ${hoursText(s.minimumBillableMinutes)}. Invoice numbers start ${s.invoiceNumberPrefix || "with no prefix"}` },
              { title: "Reminders and locks", href: "/admin/settings/reminders", meta: `${remindersMeta(s.detailReminderHours, s.billingLockEnabled)}. Email messages` },
            ]}
          />
        </div>
        <div className="flex flex-col gap-6">
          <Group
            title="Lists"
            links={[
              { title: "Position types", href: "/admin/positions", meta: countMeta(counts.positions, "position type") },
              { title: "Shift teams", href: "/admin/shifts", meta: countMeta(counts.shiftTeams, "team") },
              { title: "Job types", href: "/admin/lists/job-types", meta: countMeta(counts.jobTypes, "job type") },
              { title: "Vendor types", href: "/admin/lists/vendor-types", meta: countMeta(counts.vendorTypes, "vendor type") },
              { title: "Payment methods", href: "/admin/lists/payment-methods", meta: countMeta(counts.paymentMethods, "payment method") },
              { title: "Note presets", href: "/admin/note-presets", meta: countMeta(counts.presets, "preset") },
            ]}
          />
          <Group
            title="Agency"
            links={[
              { title: "Agency profile", href: "/admin/agency", meta: `${s.agency.name}${s.agency.logoFileId ? ", with logo" : ", no logo yet"}` },
              { title: "Notifications", href: "/admin/settings/notifications", meta: offSwitches ? `${plural(offSwitches, "switch", "switches")} turned off` : "Every email and push is on" },
              { title: "Map", href: "/admin/settings/map", meta: `Opens at ${s.mapDefaultCenter.lat}, ${s.mapDefaultCenter.lng}` },
              { title: "What's new", href: "/admin/settings/updates", meta: s.deputiesSeeWhatsNew ? "Deputies see the update banner and What's new" : "Deputies do not see the update banner or What's new" },
              { title: "Audit log", href: "/admin/audit", meta: "Every change, newest first" },
              OPS_PLANS,
              { title: "Files", href: "/admin/files", meta: "Stored documents, contracts and ops plans. Delete those no longer needed" },
            ]}
          />
          {actor.role === "admin" ? (
            <Group
              title="System"
              links={[
                emailLink(emailProblem, s.email),
                { title: "Security", href: "/admin/system/security", meta: `Codes last ${s.security.emailCodeMinutes} minutes. Trusted devices ${s.security.trustedDeviceDays} days` },
                {
                  title: "Blocked addresses",
                  href: "/admin/system/blocked-addresses",
                  meta: blockedMeta(counts.blocked),
                },
                { title: "API access", href: "/admin/api", meta: "Keys for other systems, and the API reference" },
                {
                  title: "Accessibility reports",
                  href: "/admin/accessibility-reports",
                  meta: "Problems people reported from the Accessibility page",
                  flag: counts.newReports ? <Chip tone="attention">{counts.newReports} new</Chip> : undefined,
                },
              ]}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
