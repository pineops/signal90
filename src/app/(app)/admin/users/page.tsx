import type { Metadata } from "next";
import Link from "next/link";
import { withTx } from "@/ui/shell/request";
import type { Actor } from "@/domain/actor";
import { can } from "@/domain/auth/policy";
import { userDirectory } from "@/domain/admin/views";
import { listQualifications } from "@/domain/jobs/qualifications";
import { shiftChoices } from "@/domain/shifts/manage";
import { listRanks } from "@/domain/ranks/ranks";
import { ADDRESS_STATUS_LABEL, SIGN_IN_STATUS_LABEL, W9_STATUS_LABEL } from "@/domain/users/account-labels";
import { NO_USER_FILTERS, activeUserFilters, applyUserFilters, parseUserFilters, savedUserFilters, userFilterParams, withoutW9, type UserListFilters, type UserSort } from "@/domain/users/directory-filters";
import { getSettings } from "@/domain/settings/settings";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { Icon } from "@/ui/icons";
import { PageTitle, TabLinks } from "../../_personnel/TabLinks";
import { dateLabel } from "../../_personnel/format";
import { managementActor } from "../_admin/session";
import { ROLE_LABEL, roleChoices } from "../_admin/labels";
import { InviteUser } from "./UserActions";
import { AgencyAddressReset } from "./AgencyAddressReset";
import { UsersTable, type SortHeader, type UserRowView } from "./UsersTable";
import { applyUserFiltersAction } from "./user-actions";

export const metadata: Metadata = { title: "Users" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
type Show = "active" | "suspended" | "inactive";
type DirectoryUser = Awaited<ReturnType<typeof userDirectory>>[number];

const IN_LIST: Record<Show, (u: DirectoryUser) => boolean> = {
  active: (u) => u.active,
  suspended: (u) => u.active && u.suspended,
  inactive: (u) => !u.active,
};

const FILTER_KEYS = ["role", "rank", "flag", "address", "w9", "signIn", "sort", "dir"];

function emptyText(q: string, filtered: boolean, show: Show): string {
  if (q || filtered) return "Nothing matches these filters.";
  return show === "active" ? "People you invite show up here." : "Nobody is in this list right now.";
}

const COLUMNS: Array<[UserSort, string]> = [
  ["name", "Person"],
  ["role", "Role"],
  ["rank", "Rank"],
  ["address", "Mailing address"],
  ["w9", "W-9"],
  ["signIn", "Sign-in"],
  ["lastSignIn", "Last sign-in"],
];

/** One filter as a labeled select; "" is Any. */
function FilterSelect({ label, name, value, options }: Readonly<{ label: string; name: string; value: string; options: Array<[string, string]> }>) {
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

function Filters({ f, q, show, ranks, flags, remember, w9s }: Readonly<{ f: UserListFilters; q: string; show: Show; ranks: Array<{ id: string; name: string }>; flags: Array<{ id: string; name: string }>; remember: boolean; w9s: boolean }>) {
  const on = activeUserFilters(f);
  return (
    <details className="group rounded-xl border border-line bg-surface md:rounded-2xl" open={on > 0}>
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 font-semibold [&::-webkit-details-marker]:hidden">
        <span className="flex items-center gap-2">
          <Icon name="sliders" size={18} />
          {on ? `Filters (${on} on)` : "Filters"}
        </span>
        <Icon name="chevronRight" size={16} className="transition-transform group-open:rotate-90" />
      </summary>
      <form action={applyUserFiltersAction} className="flex flex-col gap-3 border-t border-divider p-4">
        <input type="hidden" name="show" value={show} />
        <input type="hidden" name="q" value={q} />
        <input type="hidden" name="sort" value={f.sort} />
        <input type="hidden" name="dir" value={f.dir} />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FilterSelect label="Role" name="role" value={f.role} options={(["personnel", "assistant_coordinator", "coordinator", "admin"] as const).map((r): [string, string] => [r, ROLE_LABEL[r]])} />
          <FilterSelect label="Rank" name="rank" value={f.rank} options={[...ranks.map((r): [string, string] => [r.id, r.name]), ["none", "No rank"]]} />
          <FilterSelect label="Mailing address" name="address" value={f.address} options={Object.entries(ADDRESS_STATUS_LABEL)} />
          {w9s ? <FilterSelect label="W-9" name="w9" value={f.w9} options={Object.entries(W9_STATUS_LABEL)} /> : null}
          <FilterSelect label="Sign-in" name="signIn" value={f.signIn} options={Object.entries(SIGN_IN_STATUS_LABEL)} />
          <FilterSelect label="Special flag" name="flag" value={f.flag} options={flags.map((x) => [x.id, x.name])} />
          <FormField label="With that flag">
            <Select name="flagMode" defaultValue={f.flagMode}>
              <option value="has">Has it</option>
              <option value="lacks">Lacks it</option>
            </Select>
          </FormField>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">Apply filters</Button>
          <Link href={`/admin/users?show=${show}&f=1`} className="inline-flex min-h-11 items-center text-sm font-semibold">
            Reset
          </Link>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="remember" value="1" defaultChecked={remember} className="size-4.5 accent-accent" />Remember my filters
          </label>
        </div>
      </form>
    </details>
  );
}

/**
 * Staff accounts (vendor logins live on each vendor): active, suspended and turned off, with each account's health
 * (mailing address, W-9, sign-in), filters and sort in the address bar, and bulk changes; invite someone new.
 */
/** The shift teams and times to pick from on invite and bulk Set shift: coordinators and admins only (assistants approve shift requests instead). */
function shiftPicker(actor: Actor, shifts: Awaited<ReturnType<typeof shiftChoices>>): { teams: Array<{ id: string; name: string }>; times: Array<{ id: string; name: string }> } | null {
  if (!can(actor, "shiftTeams.manage")) return null;
  return { teams: shifts.teams.map((t) => ({ id: t.id, name: t.name })), times: shifts.times.map((t) => ({ id: t.id, name: t.label })) };
}

export default async function UsersPage({ searchParams }: Readonly<Props>) {
  const actor = await managementActor();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const show: Show = sp.show === "suspended" || sp.show === "inactive" ? sp.show : "active";
  const { all, ranks, flags, shifts, remembered, settings } = await withTx(async (tx) => ({
    all: await userDirectory(actor, tx),
    shifts: await shiftChoices(tx),
    ranks: (await listRanks(tx)).filter((r) => r.active),
    flags: (await listQualifications(actor, tx)).filter((f) => f.active),
    remembered: await savedUserFilters(actor, tx),
    settings: await getSettings(tx),
  }));
  const w9s = settings.w9Enabled;
  // The address bar wins; with nothing in it (and no explicit "f=1" for none), the remembered filters apply.
  const inUrl = sp.f === "1" || FILTER_KEYS.some((k) => typeof sp[k] === "string");
  const chosen = inUrl ? parseUserFilters(sp) : (remembered ?? NO_USER_FILTERS);
  // An agency that does not use W-9s has no W-9 column, filter or sort.
  const f = w9s ? chosen : withoutW9(chosen);
  const inShow = all.filter(IN_LIST[show]).filter((u) => !q || u.name.toLowerCase().includes(q) || u.email.includes(q));
  const pageNo = typeof sp.page === "string" ? Number(sp.page) : 1;
  const { matching, shown, pages, page } = applyUserFilters(inShow, f, pageNo);
  const shiftOptions = shiftPicker(actor, shifts);

  const base = userFilterParams(f);
  if (show !== "active") base.set("show", show);
  if (q) base.set("q", q);
  const hrefWith = (patch: Record<string, string | null>) => {
    const p = new URLSearchParams(base);
    p.set("f", "1");
    for (const [k, v] of Object.entries(patch)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    return `/admin/users?${p.toString()}`;
  };
  const showHref = (s: string) => hrefWith({ show: s === "active" ? null : s, page: null });
  const headers: SortHeader[] = COLUMNS.filter(([key]) => w9s || key !== "w9").map(([key, label]) => {
    const current = f.sort === key;
    const dir = current && f.dir === "asc" ? "desc" : "asc";
    const order = f.dir === "asc" ? "ascending" : "descending";
    return { key, label, href: hrefWith({ sort: key === "name" ? null : key, dir: dir === "desc" ? "desc" : null, page: null }), sorted: current ? order : null };
  });
  const rows: UserRowView[] = shown.map((u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    roleLabel: ROLE_LABEL[u.role],
    rankName: u.rankName,
    flags: u.flags,
    address: u.address,
    w9: w9s ? u.w9 : null,
    signIn: u.signIn,
    lastSignIn: u.lastSignInAt ? dateLabel(u.lastSignInAt) : "Never",
    suspended: u.suspended,
  }));

  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle>Users</PageTitle>
      <InviteUser
        roleChoices={roleChoices(actor.role)}
        ranks={ranks.map((r) => ({ id: r.id, name: r.name }))}
        flags={flags.map((x) => ({ id: x.id, name: x.name }))}
        shifts={shiftOptions ?? { teams: [], times: [] }}
        agencyAddress={settings.agency.address.trim()}
        addressLocked={!settings.staffAddressSelfEdit}
      />
      {/* managementActor admits staff only. */}
      <AgencyAddressReset agencyAddress={settings.agency.address.trim()} viewer={actor.role as "admin" | "coordinator" | "assistant_coordinator"} />
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <TabLinks
          label="Which accounts"
          current={show}
          items={[
            { key: "active", label: `Active ${all.filter((u) => u.active).length}`, href: showHref("active") },
            { key: "suspended", label: `Suspended ${all.filter((u) => u.active && u.suspended).length}`, href: showHref("suspended") },
            { key: "inactive", label: `Turned off ${all.filter((u) => !u.active).length}`, href: showHref("inactive") },
          ]}
        />
        <form role="search" action="/admin/users" className="flex gap-2">
          <input type="hidden" name="show" value={show} />
          {[...userFilterParams(f)].map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <input type="hidden" name="f" value="1" />
          <Input name="q" defaultValue={q} aria-label="Search users" placeholder="Name or email" className="md:w-64" />
          <button type="submit" className="flex size-11 shrink-0 items-center justify-center rounded-sm border border-line bg-surface hover:bg-subtle" aria-label="Search">
            <Icon name="search" size={20} />
          </button>
        </form>
      </div>
      <Filters f={f} q={q} show={show} ranks={ranks} flags={flags} remember={!!remembered} w9s={w9s} />
      <p className="m-0 text-sm text-muted" data-numeric>
        {matching.length === 1 ? "1 account" : `${matching.length} accounts`}
        {pages > 1 ? `. Page ${page} of ${pages}.` : ""}
      </p>
      {matching.length === 0 ? (
        <Card pad={false}>
          <EmptyState title="No accounts here">{emptyText(q, activeUserFilters(f) > 0, show)}</EmptyState>
        </Card>
      ) : (
        <UsersTable
          rows={rows}
          matchingIds={matching.map((u) => u.id)}
          headers={headers}
          flags={flags.map((x) => ({ id: x.id, name: x.name }))}
          ranks={ranks.map((r) => ({ id: r.id, name: r.name }))}
          shifts={shiftOptions}
          roleChoices={roleChoices(actor.role)}
        />
      )}
      {pages > 1 ? (
        <nav aria-label="Pages" className="flex flex-wrap items-center gap-3">
          {page > 1 ? <Link href={hrefWith({ page: String(page - 1) })}>Previous page</Link> : null}
          {page < pages ? <Link href={hrefWith({ page: String(page + 1) })}>Next page</Link> : null}
        </nav>
      ) : null}
    </div>
  );
}
