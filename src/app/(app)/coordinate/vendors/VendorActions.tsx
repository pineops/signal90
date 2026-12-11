"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { AddressField, addressValue, pinWire } from "@/ui/components/AddressField";
import { FormField, Input, Select, TextArea } from "@/ui/components/FormField";
import { PhoneField } from "@/ui/components/PhoneField";
import {
  addDocumentLinkAction,
  addLocationAction,
  addLoginAction,
  createVendorAction,
  deactivateVendorAction,
  editNoteAction,
  liftRestrictionAction,
  locationActiveAction,
  paymentHoldAction,
  reactivateVendorAction,
  restrictAction,
  retireNoteAction,
  updateVendorAction,
} from "../_coordinator/actions";
import { useCoordAction } from "../_coordinator/status";
import { CancelChecklist, stillPicked, type CancelItem } from "../../_shared/CancelChecklist";

type VendorFields = { name: string; typeId: string; contactName: string; phone: string; billingEmails: string; rate: string; minimumHours: string; notes: string };
type VendorType = { id: string; name: string };

function VendorFieldsForm({ value, onChange, types }: Readonly<{ value: VendorFields; onChange: (v: VendorFields) => void; types: VendorType[] }>) {
  const set = (k: keyof VendorFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <FormField label="Vendor name">
        <Input value={value.name} onChange={set("name")} required maxLength={200} />
      </FormField>
      <FormField label="Vendor type" hint="Deputies can filter details by it. Admins edit the list in Settings, Lists.">
        <Select value={value.typeId} onChange={set("typeId")} required>
          <option value="" disabled>
            Choose a type
          </option>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Contact name">
        <Input value={value.contactName} onChange={set("contactName")} maxLength={200} />
      </FormField>
      <FormField label="Phone">
        <PhoneField value={value.phone} onValue={(phone) => onChange({ ...value, phone })} />
      </FormField>
      <FormField label="Billing emails" hint="Separate several with commas.">
        <Input value={value.billingEmails} onChange={set("billingEmails")} maxLength={1000} />
      </FormField>
      <FormField label="Default rate per hour" hint="Blank uses the agency default.">
        <Input inputMode="decimal" value={value.rate} onChange={set("rate")} />
      </FormField>
      <FormField label="Minimum billable time (hours)" hint="Shorter details are billed at this length. Blank uses the agency minimum. A change applies from now on: open details, billed ones not yet paid or closed included, keep the minimum they had.">
        <Input inputMode="decimal" value={value.minimumHours} onChange={set("minimumHours")} maxLength={5} />
      </FormField>
      <FormField label="Notes" hint="A new detail for this vendor starts its Notes for deputies with these, so deputies see them there. Vendor managers do not see them.">
        <TextArea value={value.notes} onChange={set("notes")} maxLength={4000} />
      </FormField>
    </div>
  );
}

export function NewVendor({ types }: Readonly<{ types: VendorType[] }>) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<VendorFields>({ name: "", typeId: "", contactName: "", phone: "", billingEmails: "", rate: "", minimumHours: "", notes: "" });
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button onClick={() => setOpen(true)} className="w-fit">
        Add vendor
      </Button>
    );
  return (
    <Card tone="accent" as="div">
      <CardTitle>Add vendor</CardTitle>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => createVendorAction(v), (r) => router.push(`/coordinate/vendors/${r.value}`), { refresh: false });
        }}
      >
        <VendorFieldsForm value={v} onChange={setV} types={types} />
        <div className="flex gap-2">
          <Button type="submit" busy={busy}>
            Add vendor
          </Button>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
            Close
          </Button>
        </div>
      </form>
    </Card>
  );
}

export function EditVendor({ vendorId, initial, types }: Readonly<{ vendorId: string; initial: VendorFields; types: VendorType[] }>) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(initial);
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Edit vendor
      </Button>
    );
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateVendorAction({ ...v, vendorId }), () => setOpen(false));
      }}
    >
      <VendorFieldsForm value={v} onChange={setV} types={types} />
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Save vendor
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function PaymentHold({ vendorId, onHold }: Readonly<{ vendorId: string; onHold: boolean }>) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<"fix_coming" | "handled">("handled");
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button variant={onHold ? "primary" : "secondary"} onClick={() => setOpen(true)}>
        {onHold ? "Resolve payment hold" : "Place payment hold"}
      </Button>
    );
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => paymentHoldAction({ vendorId, place: !onHold, reason, outcome }), () => setOpen(false));
      }}
    >
      {onHold ? (
        <FormField label="Outcome">
          <Select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
            <option value="handled">Handled</option>
            <option value="fix_coming">Fix coming</option>
          </Select>
        </FormField>
      ) : null}
      <FormField label={onHold ? "Note" : "Reason"} hint={onHold ? "Optional" : "Future details lock and the people on them are told."}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required={!onHold} maxLength={500} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" variant={onHold ? "primary" : "danger"} busy={busy}>
          {onHold ? "Resolve hold" : "Place hold"}
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

function statusButton(active: boolean, picked: number): string {
  if (!active) return "Reactivate vendor";
  if (picked === 0) return "Deactivate vendor";
  return picked === 1 ? "Deactivate and cancel 1 detail" : `Deactivate and cancel ${picked} details`;
}

/** The vendor's upcoming details to tick for canceling, and whether the vendor canceled them. */
function UpcomingToCancel({
  upcoming,
  picked,
  onPick,
  forVendor,
  onForVendor,
}: Readonly<{ upcoming: CancelItem[]; picked: Set<string>; onPick: (s: Set<string>) => void; forVendor: boolean; onForVendor: (on: boolean) => void }>) {
  if (upcoming.length === 0) return <p className="m-0 text-sm text-muted">This vendor has no upcoming details.</p>;
  return (
    <>
      <CancelChecklist legend={`Cancel upcoming details? Unticked ones stay on (${upcoming.length})`} items={upcoming} picked={picked} onChange={onPick} forVendor={forVendor} />
      {picked.size ? (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={forVendor} onChange={(e) => onForVendor(e.target.checked)} className="size-4.5 shrink-0 accent-accent" />
          <span>The vendor canceled (late cancellation pay applies inside the window)</span>
        </label>
      ) : null}
    </>
  );
}

/**
 * Deactivate (with a reason) or Reactivate. Deactivating opens with the vendor's upcoming details (`upcoming`, loaded
 * by the page when asked) to tick the ones to cancel; unticked details stay on. Its logins cannot sign in while off.
 */
export function VendorActive({ vendorId, active, upcoming }: Readonly<{ vendorId: string; active: boolean; upcoming: CancelItem[] | null }>) {
  const router = useRouter();
  const here = `/coordinate/vendors/${vendorId}`;
  const [reason, setReason] = useState("");
  const [chosen, setPicked] = useState<Set<string>>(new Set());
  // Only details still listed: after a deactivation, the canceled ones are gone from the list the next time it opens.
  const picked = stillPicked(chosen, upcoming ?? []);
  const [forVendor, setForVendor] = useState(false);
  const [reactivating, setReactivating] = useState(false);
  const { run, busy } = useCoordAction();

  if (active && !upcoming)
    return (
      <Button variant="secondary" onClick={() => router.push(`${here}?deactivate=1#vendor-status`, { scroll: false })}>
        Deactivate vendor
      </Button>
    );
  if (!active && !reactivating)
    return (
      <Button variant="secondary" onClick={() => setReactivating(true)}>
        Reactivate vendor
      </Button>
    );
  const done = () => router.replace(here, { scroll: false });
  return (
    <form
      id="vendor-status"
      className="flex w-full scroll-mt-24 flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (active) run(() => deactivateVendorAction({ vendorId, reason, cancelJobIds: [...picked], forVendor: picked.size > 0 && forVendor }), done, { refresh: false });
        else run(() => reactivateVendorAction({ vendorId, reason }), () => setReactivating(false));
      }}
    >
      <FormField label="Reason" hint={active ? "Kept in the audit log. Its logins cannot sign in until the vendor is reactivated." : "Kept in the audit log. Its logins can sign in again; canceled details stay canceled."}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      {active && upcoming ? <UpcomingToCancel upcoming={upcoming} picked={picked} onPick={setPicked} forVendor={forVendor} onForVendor={setForVendor} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant={active ? "danger" : "primary"} busy={busy}>
          {statusButton(active, picked.size)}
        </Button>
        <Button type="button" variant="secondary" onClick={() => (active ? done() : setReactivating(false))}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function AddLocation({ vendorId }: Readonly<{ vendorId: string }>) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [address, setAddress] = useState(() => addressValue(""));
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Add location
      </Button>
    );
  return (
    <form
      className="flex w-full flex-col gap-3 px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        const pin = pinWire(address);
        run(() => addLocationAction({ vendorId, name, address: address.address, ...(pin === undefined ? {} : { pin }) }), () => {
          setName("");
          setAddress(addressValue(""));
          setOpen(false);
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Location name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </FormField>
      </div>
      <AddressField label="Address" hint="Street, city and ZIP. Used for the map pin." value={address} onChange={setAddress} pin />
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Add location
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function LocationActive({ locationId, active, name }: Readonly<{ locationId: string; active: boolean; name: string }>) {
  const { run, busy } = useCoordAction();
  return (
    <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => locationActiveAction({ locationId, active: !active }))} aria-label={`${active ? "Deactivate" : "Reactivate"}, ${name}`}>
      {active ? "Deactivate" : "Reactivate"}
    </Button>
  );
}

/** Uploads through the documents API (multipart), so large files skip the server action body limit. */
async function uploadDocument(vendorId: string, form: { kind: string; label: string; signedOn: string; expiresOn: string }, file: File) {
  const body = new FormData();
  for (const [k, v] of Object.entries(form)) if (v) body.set(k, v);
  body.set("file", file);
  const res = await fetch(`/api/v1/vendors/${vendorId}/documents`, { method: "POST", body });
  if (res.ok) return { ok: true as const, message: "Document uploaded." };
  const err = await res.json().catch(() => null);
  return { ok: false as const, error: err?.error?.message ?? "The upload did not go through. Check the file and try again." };
}

export function AddDocumentLink({ vendorId }: Readonly<{ vendorId: string }>) {
  const [open, setOpen] = useState<"link" | "file" | null>(null);
  const [f, setF] = useState({ kind: "contract" as "contract" | "other", label: "", url: "", signedOn: "", expiresOn: "" });
  const [file, setFile] = useState<File | null>(null);
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => setOpen("file")}>
          Upload
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen("link")}>
          Add link
        </Button>
      </div>
    );
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const meta = { kind: f.kind, label: f.label, signedOn: f.signedOn, expiresOn: f.expiresOn };
        run(() => (open === "file" && file ? uploadDocument(vendorId, meta, file) : addDocumentLinkAction({ vendorId, ...f })), () => setOpen(null));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Kind">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as "contract" | "other" })}>
            <option value="contract">Contract</option>
            <option value="other">Other document</option>
          </Select>
        </FormField>
        <FormField label="Label">
          <Input value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} required maxLength={200} />
        </FormField>
        {open === "link" ? (
          <FormField label="Link" hint="Must start with https://">
            <Input type="url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} required />
          </FormField>
        ) : (
          <FormField label="File" hint="PDF or Word">
            <Input type="file" accept=".pdf,.doc,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required className="py-2" />
          </FormField>
        )}
        <FormField label="Signed on" hint="Optional">
          <Input type="date" value={f.signedOn} onChange={(e) => setF({ ...f, signedOn: e.target.value })} />
        </FormField>
        <FormField label="Expires on" hint="Optional. Coordinators are reminded 60 and 30 days before.">
          <Input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} />
        </FormField>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          {open === "file" ? "Upload" : "Add link"}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(null)}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function NoteTools({ noteId, body, approved }: Readonly<{ noteId: string; body: string; approved: boolean }>) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(body);
  const { run, busy } = useCoordAction();
  if (editing)
    return (
      <form
        className="flex w-full flex-col gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => editNoteAction({ noteId, body: text }), () => setEditing(false));
        }}
      >
        <FormField label="Note">
          <TextArea value={text} onChange={(e) => setText(e.target.value)} required maxLength={2000} />
        </FormField>
        <div className="flex gap-2">
          <Button type="submit" size="sm" busy={busy}>
            Save note
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(false)}>
            Close
          </Button>
        </div>
      </form>
    );
  return (
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
        Edit
      </Button>
      {approved ? (
        <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => retireNoteAction(noteId))}>
          Retire
        </Button>
      ) : null}
    </div>
  );
}

export function Restrict({ vendorId, people }: Readonly<{ vendorId: string; people: Array<{ id: string; name: string }> }>) {
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState("");
  const [reason, setReason] = useState("");
  const [remove, setRemove] = useState(true);
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Restrict a deputy
      </Button>
    );
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => restrictAction({ vendorId, userId, reason, removeFromFutureDetails: remove }), () => setOpen(false));
      }}
    >
      <FormField label="Deputy">
        <Select value={userId} onChange={(e) => setUserId(e.target.value)} required>
          <option value="">Choose a deputy</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Reason" hint="Coordinators only. The vendor and the deputy are not told the reason.">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} className="size-4.5 accent-accent" />Remove them from this vendor&apos;s future details
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Restrict
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

export function LiftRestriction({ restrictionId, name }: Readonly<{ restrictionId: string; name: string }>) {
  const { run, busy } = useCoordAction();
  return (
    <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => liftRestrictionAction(restrictionId))} aria-label={`Lift, ${name}`}>
      Lift
    </Button>
  );
}

export function AddLogin({ vendorId }: Readonly<{ vendorId: string }>) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Add login
      </Button>
    );
  return (
    <form
      className="flex w-full flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addLoginAction({ vendorId, name, email }), () => setOpen(false));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Name">
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </FormField>
        <FormField label="Email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </FormField>
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Add and invite
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}
