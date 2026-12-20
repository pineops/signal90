"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { AddressStatus, SignInStatus, W9Status } from "@/domain/users/account-labels";
import type { BulkPlan, BulkResult, BulkUserAction, StaffRole } from "@/domain/users/bulk";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { Notice } from "@/ui/components/Notice";
import { ScrollRegion } from "@/ui/components/ScrollRegion";
import { Icon } from "@/ui/icons";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { AddressChip, FlagChips, SignInChip, W9HealthChip } from "./status-chips";
import { bulkPlanAction, bulkRunAction } from "./user-actions";
import { ClashList } from "../shifts/ClashList";
import { ROLE_LABEL } from "../_admin/labels";

export type UserRowView = {
  id: string;
  name: string;
  email: string;
  roleLabel: string;
  role: string;
  rankName: string | null;
  flags: Array<{ id: string; name: string }>;
  address: AddressStatus;
  /** Null when the agency does not use W-9s: no W-9 column. */
  w9: W9Status | null;
  signIn: SignInStatus;
  lastSignIn: string;
  suspended: boolean;
};

type Option = { id: string; name: string };
export type SortHeader = { key: string; label: string; href: string; sorted: "ascending" | "descending" | null };

type Kind = BulkUserAction["kind"];
const KINDS: Array<{ kind: Kind; label: string }> = [
  { kind: "flag_add", label: "Add a special flag" },
  { kind: "flag_remove", label: "Remove a special flag" },
  { kind: "rank", label: "Change rank" },
  { kind: "role", label: "Change role" },
  { kind: "password_reset", label: "Send a password reset email" },
  { kind: "resend_invite", label: "Resend the invite (Invited only)" },
  { kind: "shift", label: "Set shift" },
];

type Draft = { kind: Kind | ""; flagId: string; rankId: string; role: StaffRole; reason: string; teamId: string; timeId: string };
type ShiftOptions = { teams: Option[]; times: Option[] };

function toAction(d: Draft): BulkUserAction | null {
  switch (d.kind) {
    case "flag_add":
    case "flag_remove":
      return d.flagId ? { kind: d.kind, qualificationId: d.flagId } : null;
    case "rank":
      return { kind: "rank", rankId: d.rankId || null, reason: d.reason };
    case "role":
      return { kind: "role", role: d.role, reason: d.reason };
    case "password_reset":
    case "resend_invite":
      return { kind: d.kind };
    case "shift":
      // Both or neither: None for both takes people off their shift.
      return Boolean(d.teamId) === Boolean(d.timeId) ? { kind: "shift", shiftTeamId: d.teamId || null, shiftTimeId: d.timeId || null } : null;
    default:
      return null;
  }
}

const box = "size-4.5 shrink-0 accent-accent";

function ResultCard({ result, onDone }: Readonly<{ result: BulkResult; onDone: () => void }>) {
  return (
    <Card tone="accent" as="div" aria-live="polite">
      <CardTitle>{result.summary}: done</CardTitle>
      <p className="m-0">
        <span data-numeric className="font-semibold">
          {result.changed.length}
        </span>{" "}
        changed,{" "}
        <span data-numeric className="font-semibold">
          {result.skipped.length}
        </span>{" "}
        skipped.
      </p>
      {result.skipped.length ? <PeopleList title="Skipped" people={result.skipped.map((p) => ({ ...p, note: p.reason }))} /> : null}
      {result.changed.length ? <PeopleList title="Changed" people={result.changed.map((p) => ({ ...p, note: p.change }))} /> : null}
      <Button variant="secondary" className="w-fit" onClick={onDone}>
        Close
      </Button>
    </Card>
  );
}

/** `roleChoices`: the roles Change role offers; none leaves Change role out (assistant coordinators give no role). */
function ChangeFields({ d, set, flags, ranks, shifts, roleChoices, needsReason }: Readonly<{ d: Draft; set: (patch: Partial<Draft>) => void; flags: Option[]; ranks: Option[]; shifts: ShiftOptions | null; roleChoices: StaffRole[]; needsReason: boolean }>) {
  return (
    <div className="grid gap-3 md:grid-cols-3">
      <FormField label="Change">
        <Select value={d.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>
          <option value="">Choose a change</option>
          {KINDS.filter((k) => (k.kind !== "role" || roleChoices.length > 0) && (k.kind !== "shift" || shifts !== null)).map((k) => (
            <option key={k.kind} value={k.kind}>
              {k.label}
            </option>
          ))}
        </Select>
      </FormField>
      {d.kind === "flag_add" || d.kind === "flag_remove" ? (
        <FormField label="Special flag">
          <Select value={d.flagId} onChange={(e) => set({ flagId: e.target.value })}>
            <option value="">Choose a flag</option>
            {flags.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      {d.kind === "rank" ? (
        <FormField label="New rank">
          <Select value={d.rankId} onChange={(e) => set({ rankId: e.target.value })}>
            <option value="">No rank</option>
            {ranks.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      {d.kind === "role" ? (
        <FormField label="New role" hint={roleChoices.includes("admin") ? undefined : "Only admins change anyone to or from admin."}>
          <Select value={d.role} onChange={(e) => set({ role: e.target.value as Draft["role"] })}>
            {roleChoices.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </Select>
        </FormField>
      ) : null}
      {d.kind === "shift" && shifts ? (
        <>
          <FormField label="Team" hint="None for both takes people off their shift.">
            <Select value={d.teamId} onChange={(e) => set({ teamId: e.target.value })}>
              <option value="">None</option>
              {shifts.teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Shift time">
            <Select value={d.timeId} onChange={(e) => set({ timeId: e.target.value })}>
              <option value="">None</option>
              {shifts.times.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </FormField>
        </>
      ) : null}
      {needsReason ? (
        <FormField label="Reason" hint="Kept in the audit log with each change.">
          <Input value={d.reason} onChange={(e) => set({ reason: e.target.value })} maxLength={500} required />
        </FormField>
      ) : null}
    </div>
  );
}

/** For Set shift: each person's sign-ups the new shift would block, with links. The change can still go ahead. */
function BulkClashes({ apply }: Readonly<{ apply: BulkPlan["apply"] }>) {
  const hit = apply.filter((p) => p.clashes.length > 0);
  if (hit.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="bulk-clashes">
      <h3 className="m-0 text-sm font-semibold">Sign-ups the new shift would block ({hit.length === 1 ? "1 person" : `${hit.length} people`})</h3>
      {hit.map((p) => (
        <ClashList key={p.id} clashes={p.clashes} lead={`${p.name}: these stay as they are; handle each on its detail.`} />
      ))}
    </div>
  );
}

function PlanView({ plan, busy, onRun, onBack }: Readonly<{ plan: BulkPlan; busy: boolean; onRun: () => void; onBack: () => void }>) {
  return (
    <div className="flex flex-col gap-3 rounded-md border border-line p-3">
      <p className="m-0 font-semibold">{plan.summary}</p>
      {plan.apply.length ? <PeopleList title={`Will change (${plan.apply.length})`} people={plan.apply.map((p) => ({ ...p, note: p.change }))} /> : <Notice tone="warning">Nobody selected can take this change.</Notice>}
      <BulkClashes apply={plan.apply} />
      {plan.skip.length ? <PeopleList title={`Skipped (${plan.skip.length})`} people={plan.skip.map((p) => ({ ...p, note: p.reason }))} /> : null}
      <div className="flex flex-wrap gap-2">
        {plan.apply.length ? (
          <Button busy={busy} onClick={onRun}>
            {plan.apply.length === 1 ? "Change 1 person" : `Change ${plan.apply.length} people`}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  );
}

/** The bulk bar: choose the change, then a confirm step that lists who changes and who is skipped, then the result. */
function BulkBar({ ids, flags, ranks, shifts, roleChoices, onDone }: Readonly<{ ids: string[]; flags: Option[]; ranks: Option[]; shifts: ShiftOptions | null; roleChoices: StaffRole[]; onDone: () => void }>) {
  const [d, setD] = useState<Draft>({ kind: "", flagId: "", rankId: "", role: "personnel", reason: "", teamId: "", timeId: "" });
  // The preview with the change and people it was asked for: Change runs exactly that, never a later draft.
  const [planned, setPlanned] = useState<{ plan: BulkPlan; ids: string[]; action: BulkUserAction } | null>(null);
  const [result, setResult] = useState<BulkResult | null>(null);
  const { run, busy } = useCoordAction();
  // Bumped on every edit, so a preview that answers after the draft changed is dropped.
  const draftVersion = useRef(0);
  const action = toAction(d);
  const needsReason = d.kind === "rank" || d.kind === "role";
  const ready = !!action && (!needsReason || d.reason.trim().length > 0);
  const set = (patch: Partial<Draft>) => {
    draftVersion.current += 1;
    setD({ ...d, ...patch });
    setPlanned(null);
  };
  const review = (a: BulkUserAction) => {
    const version = draftVersion.current;
    const forIds = ids;
    run(
      () => bulkPlanAction(forIds, a),
      (r) => {
        if (draftVersion.current !== version) return;
        setPlanned({ plan: JSON.parse(r.value ?? "null"), ids: forIds, action: a });
      },
      { refresh: false, quiet: true },
    );
  };

  if (result) return <ResultCard result={result} onDone={onDone} />;

  return (
    <Card tone="accent" as="div">
      <CardTitle>Change {ids.length === 1 ? "1 person" : `${ids.length} people`}</CardTitle>
      <ChangeFields d={d} set={set} flags={flags} ranks={ranks} shifts={shifts} roleChoices={roleChoices} needsReason={needsReason} />
      {planned ? (
        <PlanView
          plan={planned.plan}
          busy={busy}
          onRun={() => run(() => bulkRunAction(planned.ids, planned.action), (r) => setResult(JSON.parse(r.value ?? "null")))}
          onBack={() => setPlanned(null)}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button disabled={!ready} busy={busy} onClick={() => action && review(action)}>
            Review change
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Close
          </Button>
        </div>
      )}
    </Card>
  );
}

function PeopleList({ title, people }: Readonly<{ title: string; people: Array<{ id: string; name: string; note: string }> }>) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="m-0 text-sm font-semibold">{title}</h3>
      <ul className="m-0 flex max-h-64 list-none flex-col divide-y divide-divider overflow-y-auto p-0 text-sm">
        {people.map((p) => (
          <li key={p.id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
            <span className="font-medium">{p.name}</span>
            <span className="text-muted">{p.note}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Management, Users: a sortable table on desktop and cards on a phone, each row with a checkbox; select the page or
 * everyone matching the filters, then change them together with the bulk bar.
 */
export function UsersTable({
  rows,
  matchingIds,
  headers,
  flags,
  ranks,
  shifts,
  roleChoices,
}: Readonly<{ rows: UserRowView[]; matchingIds: string[]; headers: SortHeader[]; flags: Option[]; ranks: Option[]; shifts: ShiftOptions | null; roleChoices: StaffRole[] }>) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState(false);
  const ids = [...picked];
  const pageAll = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const toggle = (id: string) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const togglePage = () =>
    setPicked((s) => {
      const next = new Set(s);
      for (const r of rows) if (pageAll) next.delete(r.id);
      else next.add(r.id);
      return next;
    });
  const check = (u: UserRowView) => (
    <label className="-m-2.5 flex size-11 shrink-0 cursor-pointer items-center justify-center">
      <input type="checkbox" className={box} checked={picked.has(u.id)} onChange={() => toggle(u.id)} />
      <span className="sr-only">Select {u.name}</span>
    </label>
  );
  const sortHeader = (h: SortHeader) => (
    <th key={h.key} scope="col" aria-sort={h.sorted ?? undefined} className="px-3 py-2.5 text-left text-xs font-semibold text-muted">
      <Link href={h.href} className="inline-flex min-h-8 items-center gap-1 text-muted no-underline hover:text-ink">
        {h.label}
        {h.sorted ? <Icon name="chevronRight" size={14} className={h.sorted === "ascending" ? "-rotate-90" : "rotate-90"} /> : null}
      </Link>
    </th>
  );

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className={box} checked={pageAll} onChange={togglePage} disabled={rows.length === 0} />Select all on this page
        </label>
        {matchingIds.length > rows.length ? (
          <button type="button" className="min-h-11 text-sm font-semibold text-link underline" onClick={() => setPicked(new Set(matchingIds))}>
            Select all {matchingIds.length} matching
          </button>
        ) : null}
        <span className="text-sm text-muted" data-numeric aria-live="polite">
          {ids.length ? `${ids.length} selected` : ""}
        </span>
        {ids.length ? (
          <>
            <button type="button" className="min-h-11 text-sm font-semibold text-link underline" onClick={() => setPicked(new Set())}>
              Clear selection
            </button>
            <Button size="sm" onClick={() => setEditing(true)} aria-expanded={editing}>
              Change selected
            </Button>
          </>
        ) : null}
      </div>
      {editing && ids.length ? (
        <BulkBar
          key={ids.join(",")}
          ids={ids}
          flags={flags}
          ranks={ranks}
          shifts={shifts}
          roleChoices={roleChoices}
          onDone={() => {
            setEditing(false);
            setPicked(new Set());
          }}
        />
      ) : null}

      {/* Desktop: the table. */}
      <ScrollRegion label="Users" className="hidden overflow-x-auto rounded-2xl border border-line bg-surface md:block">
        <table className="w-full border-collapse text-body">
          <caption className="sr-only">Users</caption>
          <thead>
            <tr>
              <th scope="col" className="w-11 px-3 py-2.5">
                <span className="sr-only">Selected</span>
              </th>
              {headers.map(sortHeader)}
              <th scope="col" className="px-3 py-2.5 text-left text-xs font-semibold text-muted">
                Special flags
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((u) => (
              <tr key={u.id} className="border-t border-divider">
                <td className="px-3 py-3 align-top">{check(u)}</td>
                <td className="px-3 py-3 align-top">
                  <span className="flex flex-col">
                    <Link href={`/admin/users/${u.id}`} className="font-medium">
                      {u.name}
                    </Link>
                    <span className="text-sm break-all text-muted">{u.email}</span>
                    {u.suspended ? <Chip tone="danger">Suspended</Chip> : null}
                  </span>
                </td>
                <td className="px-3 py-3 align-top">{u.roleLabel}</td>
                <td className="px-3 py-3 align-top">{u.rankName ?? <span className="text-muted">No rank</span>}</td>
                <td className="px-3 py-3 align-top">
                  <AddressChip status={u.address} />
                </td>
                {u.w9 ? (
                  <td className="px-3 py-3 align-top">
                    <W9HealthChip status={u.w9} />
                  </td>
                ) : null}
                <td className="px-3 py-3 align-top">
                  <SignInChip status={u.signIn} />
                </td>
                <td className="px-3 py-3 align-top text-sm whitespace-nowrap" data-numeric>
                  {u.lastSignIn}
                </td>
                <td className="px-3 py-3 align-top">
                  <FlagChips flags={u.flags} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>

      {/* Phone: one card per person. */}
      <ul className="m-0 flex list-none flex-col gap-2.5 p-0 md:hidden" aria-label="Users">
        {rows.map((u) => (
          <li key={u.id} className="flex gap-3 rounded-xl border border-line bg-surface px-4 py-3.25">
            {check(u)}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <Link href={`/admin/users/${u.id}`} className="font-medium">
                {u.name}
              </Link>
              <span className="text-sm break-all text-muted">{u.email}</span>
              <span className="text-sm">
                {u.roleLabel}, {u.rankName ?? "No rank"}
              </span>
              <dl className="m-0 grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted">Address</dt>
                <dd className="m-0">
                  <AddressChip status={u.address} />
                </dd>
                {u.w9 ? (
                  <>
                    <dt className="text-muted">W-9</dt>
                    <dd className="m-0">
                      <W9HealthChip status={u.w9} />
                    </dd>
                  </>
                ) : null}
                <dt className="text-muted">Sign-in</dt>
                <dd className="m-0 flex flex-wrap items-center gap-2">
                  <SignInChip status={u.signIn} />
                  <span className="text-muted">{u.lastSignIn}</span>
                </dd>
              </dl>
              {u.suspended ? <Chip tone="danger">Suspended</Chip> : null}
              {u.flags.length ? <FlagChips flags={u.flags} /> : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
