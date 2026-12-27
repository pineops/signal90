import { z } from "zod";
import { LARGE_PRINT } from "@/domain/audit/labels";
import type { Action } from "@/domain/auth/policy";
import { agencyDate } from "./dates";

/**
 * Every /api/v1 route: its method, path, summary and Zod schemas. Each route file passes its entry to apiHandler,
 * and the OpenAPI document at /api/v1/openapi.json is built from this list, so the two cannot drift apart (a test
 * scans the route files against it).
 */
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type RouteDef = {
  method: Method;
  /** Under /api/v1, with `{name}` for path parameters. */
  path: string;
  summary: string;
  description?: string;
  tag?: string;
  /** JSON body. */
  body?: z.ZodType;
  /** Multipart fields (name to description); the route reads the form itself, within the upload limit. */
  form?: Record<string, string>;
  query?: z.ZodType;
  /** The `data` of a JSON answer, or a file (see `file`). */
  response: z.ZodType;
  status?: 200 | 201;
  /** No sign-in needed. */
  public?: true;
  /** A read sent as POST (it changes nothing): an API key needs only the read scope. */
  readOnly?: true;
  /** A W-9 file: an API key also needs the w9 scope. */
  w9?: true;
  /** A file read, or a record named by id: someone else's answers 404, not 403, so ids cannot be probed. */
  hideForbidden?: true;
  /** `{id}` may also be a detail number (`9`), which the route resolves itself. */
  detailNumber?: true;
  /** `{id}` may also be an invoice number (`ED-000004`), which the route resolves itself. */
  invoiceNumber?: true;
  /** Checked before the query and body, so a refused caller never learns what they accept. */
  can?: Action;
  /** A GET that writes (an audited export): with the session cookie, refused when the browser says another site started it. */
  ownPages?: true;
};

type Spec = Omit<RouteDef, "method" | "path">;
type Keyed<T extends Record<string, Spec>> = {
  [K in keyof T]: T[K] & (K extends `${infer M extends Method} ${infer P}` ? { method: M; path: P } : never);
};

function define<const T extends Record<string, Spec>>(specs: T): Keyed<T> {
  const out: Record<string, RouteDef> = {};
  for (const [key, spec] of Object.entries(specs)) {
    const [method, path] = key.split(" ") as [Method, string];
    out[key] = { ...spec, method, path };
  }
  return out as Keyed<T>;
}

// Building blocks

/** A file answer. The OpenAPI document shows it as a download of this type. */
const file = (contentType: string, description: string) => z.custom<Uint8Array>().meta({ file: contentType, description });
export function fileType(schema: z.ZodType): string | null {
  const meta = z.globalRegistry.get(schema) as { file?: string } | undefined;
  return meta?.file ?? null;
}

const record = (description: string) => z.object({ id: z.string() }).loose().meta({ description });
const list = (description: string) => z.array(record(description));
const ok = z.object({ ok: z.literal(true) });
const anything = (description: string) => z.unknown().meta({ description });
const csv = z
  .string()
  .transform((s) => s.split(",").filter(Boolean))
  .meta({ description: "Comma-separated list." });
const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const page = z.coerce.number().int().min(1).meta({ description: "1-based page number." });
const text = z.string();
const optText = z.string().nullable().optional();
/** A W-9 file: one from the history by id, and `inline=1` to show it in the page instead of downloading it. */
const W9_FILE_QUERY = z.object({ w9: z.string().optional(), inline: z.enum(["1"]).optional() }).loose();
const ids = z.array(z.string());
const bulkAction = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("flag_add"), qualificationId: text }),
  z.object({ kind: z.literal("flag_remove"), qualificationId: text }),
  z.object({ kind: z.literal("rank"), rankId: z.string().nullable(), reason: text }),
  z.object({ kind: z.literal("role"), role: z.enum(["personnel", "assistant_coordinator", "coordinator", "admin"]), reason: text }),
  z.object({ kind: z.literal("password_reset") }),
  z.object({ kind: z.literal("resend_invite") }),
  z.object({ kind: z.literal("shift"), shiftTeamId: z.string().nullable(), shiftTimeId: z.string().nullable() }),
]);

const safety = z
  .object({
    notes: z.string(),
    addresses: z.array(z.object({ address: z.string(), description: z.string(), lat: z.number().nullable().optional(), lng: z.number().nullable().optional() }).loose()),
  })
  .loose();

const jobBody = z
  .object({
    vendorId: text,
    locationId: z.string().nullable(),
    typeId: text,
    title: text,
    description: optText,
    notes: optText,
    startAt: text.meta({ description: "ISO 8601 timestamp." }),
    endAt: text.meta({ description: "ISO 8601 timestamp." }),
    rateCents: z.number().int().nullable(),
    positions: z.array(z.object({ positionTypeId: text, count: z.number().int() }).loose()),
    opsPlanRequired: z.boolean(),
    opsPlanDueAt: z.string().nullable(),
    contactName: optText,
    contactPhone: optText,
    held: z.boolean(),
    flex: z.object({ earliestStartAt: text, latestEndAt: text, allowShorter: z.boolean() }).nullable(),
    safety,
    rateOverrideReason: optText,
    conflictOverride: z.object({ reason: text, fingerprint: text }).nullable(),
    reminderNote: optText,
  })
  .partial()
  .loose();

/** Create anyway when a live detail already has the same vendor, place, start and end. */
const allowDuplicate = z.boolean().optional().meta({ description: "Create the detail even when a live one has the same vendor, place, start and end." });
const confirmW9 = z.boolean().optional().meta({ description: "Needed when the email would carry the payee's W-9. Without it such a call is refused (400) and nothing is sent." });

/** A payment: a date-only paid date is agency midnight, so cash-basis year boundaries hold. */
const payment = z.object({
  paymentMethodId: z.string().min(1, "Choose a payment method."),
  reference: z.string().default(""),
  paidAt: agencyDate("start"),
  note: z.string().optional(),
});
/** A last day with the agency: an agency date, today or earlier. */
const lastDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the last day as a date (YYYY-MM-DD).").meta({ description: "The last day with the agency (YYYY-MM-DD, an agency day), today or earlier." });
/** The departure checklist; `signups` names its first list ("upcoming" in a preview, "removed" after deactivation). */
const departureLists = <K extends string>(signups: K) =>
  z.object({
    [signups]: z.array(z.object({ assignmentId: text, status: text, jobId: text, jobNumber: z.number(), title: text, vendorName: text, position: text, startAt: text, endAt: text }).loose()),
    unbilled: z.array(z.object({ assignmentId: text, jobId: text, jobNumber: z.number(), title: text, vendorName: text, startAt: text, endAt: text, lateCancel: z.boolean() }).loose()),
    unpaid: z.array(z.object({ invoiceId: text, number: text, jobId: text, status: text, totalCents: z.number().int() }).loose()),
  } as Record<K | "unbilled" | "unpaid", z.ZodType>);
const reportSpec = z.object({ spec: anything("A report spec (dataset, groupBy, measures, filters, from, to). Date-only from and to are agency days.") }).loose();
/** A report period: a date-only From is the start of that agency day and a date-only To is its end. */
const period = z.object({ from: agencyDate("start").optional(), to: agencyDate("end").optional() });
const vendorBody = z
  .object({
    name: text,
    typeId: z.string().nullable(),
    contactName: optText,
    phone: optText,
    billingEmails: z.array(z.string()),
    defaultRateCents: z.number().int().nullable(),
    minimumBillableMinutes: z.number().int().min(0).max(1440).nullable(),
    notes: optText,
    invoiceSendSchedule: z.enum(["immediate", "weekly", "every_2_weeks", "monthly"]).nullable(),
    emailApprovedInvoices: z.boolean(),
    requiresCurrentYearW9: z.boolean(),
  })
  .partial()
  .loose();
/** Creating a vendor: a name; everything else may be left out. */
const vendorCreate = z
  .object({
    name: text,
    typeId: z.string().nullable().default(null),
    contactName: z.string().nullable().default(null),
    phone: z.string().nullable().default(null),
    billingEmails: z.array(z.string()).default([]),
    defaultRateCents: z.number().int().nullable().default(null),
    minimumBillableMinutes: z.number().int().min(0).max(1440).nullable().default(null),
    notes: z.string().nullable().default(null),
    invoiceSendSchedule: z.enum(["immediate", "weekly", "every_2_weeks", "monthly"]).nullable().optional(),
  })
  .loose();
const pin = z.object({ lat: z.number(), lng: z.number(), source: z.enum(["auto", "manual"]) });
const locationBody = z.object({ name: text, address: z.string().nullable(), notes: optText, pin: pin.nullable().optional() }).partial().loose();
const vendorContactCreate = z.object({ name: text, phone: text, email: z.string().nullable().optional(), notes: optText });
const locationCreate = z.object({ name: text, address: z.string().nullable().default(null), notes: optText, pin: pin.nullable().optional() }).loose();
const auditSelection = z.object({ query: z.record(z.string(), z.union([z.string(), z.array(z.string())])).default({}), ids: ids.optional() });
const audience = z.union([
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("users"), userIds: ids }),
  z.object({ kind: z.literal("rank"), rankIds: ids }),
  z.object({ kind: z.literal("job"), jobId: text }),
  z.object({ kind: z.literal("coordinators") }),
]);

export const routes = define({
  // API description and full data access
  "GET /openapi.json": { tag: "API", summary: "This OpenAPI document", description: "Needs sign-in or an API key, like every other route.", response: anything("OpenAPI 3.1 document.") },
  "GET /data/{entity}": {
    can: "data.readAll",
    ownPages: true,
    tag: "Data",
    summary: "Read every record of a table",
    description:
      "Admins and API keys with read scope. Rows are ordered by id. Use `limit` (1 to 500, default 100) and pass `nextCursor` back as `cursor` for the next page. `updatedSince` keeps rows changed at or after that instant (a date-only value is agency midnight). Any other query parameter is an equality filter on a column (camelCase name). Secret columns (key and token hashes, encrypted links, push keys, storage keys) are never returned. In shift_teams and shift_times, `flexible: true` is the built-in Flexible row; its cycle, anchorDate, startTime and endTime are null.",
    query: z
      .object({
        updatedSince: agencyDate("start").optional(),
        cursor: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .catchall(z.string()),
    response: z.array(record("A row.")),
  },
  "GET /export": {
    can: "data.readAll",
    ownPages: true,
    tag: "Data",
    summary: "Export every table as a zip",
    description:
      "Admins and API keys with read scope. A zip with one JSON or CSV file per table, streamed. W-9 and other files are listed by id in the files table, not included. CSV is for spreadsheets: a value starting with =, +, - (not a plain negative number), @, a tab or a carriage return gets a leading ', so a value that already starts with ' reads back the same. JSON keeps every value exactly: use it to move data.",
    query: z.object({ format: z.enum(["json", "csv"]) }),
    response: file("application/zip", "A zip of every table."),
  },

  // Agency
  "GET /agency/logo": { tag: "Agency", summary: "The agency logo (PNG)", public: true, response: file("image/png", "The logo.") },
  "POST /agency/logo": { tag: "Agency", summary: "Upload the agency logo", form: { logo: "PNG, SVG, JPG or WebP, up to 20 MB." }, response: z.object({ message: text }) },
  "GET /agency/notifications": {
    tag: "Agency",
    summary: "The agency's notification switches",
    description:
      "Coordinators and admins. `channels` maps a notification type to a recipient group (vendor, personnel, assistant, coordinator, admin) to `{ email, push }`; anything missing is on. Kept for older callers: a read-only `staff` value per type, for each channel a staff group has a stored switch for. It is on only when every staff group that gets that channel for the type has it on, and off when any one of them is off. Off does not mean staff alerts are stopped: each staff group whose own switch is on still gets them. The staff group switches (assistant, coordinator, admin) are what the agency uses; read those, not `staff`.",
    response: z.object({ channels: anything("Type, then group, then channel.") }),
  },
  "PATCH /agency/notifications": {
    tag: "Agency",
    summary: "Turn notification switches on or off",
    description:
      "Coordinators and admins. Groups: vendor, personnel, assistant, coordinator, admin. Only the switches sent change. Kept for older callers: `staff` is still accepted and sets every staff group (assistant, coordinator, admin) the type has. A `staff` channel sent alone for a type always applies to every staff group the type has, even when it equals what a read gives. Sent next to a staff group's value for the same channel, a `staff` channel equal to what a read gives is ignored, so a read sent back changes nothing, and a read with only `staff` changed applies it. A staff group sent with it that differs from both what is stored and `staff` is refused (400), and so is `staff` on a type no staff group gets. The reply has the same read-only `staff` value as a read. Locked types (sign-in codes, invitations, password reset, the invoice to the vendor, the test email) cannot be turned off. While the agency does not use W-9s, a request that sets a W-9 switch is refused and nothing changes.",
    body: z.object({ channels: z.record(z.string(), z.record(z.string(), z.object({ email: z.boolean().optional(), push: z.boolean().optional() }))) }),
    response: z.object({ channels: anything("Type, then group, then channel.") }),
  },
  "GET /ranks": { tag: "Agency", summary: "Ranks", response: list("A rank.") },

  // Jobs (details)
  "GET /jobs": {
    tag: "Jobs",
    summary: "List details",
    query: z
      .object({
        from: agencyDate("start").optional(),
        to: agencyDate("end").optional(),
        status: csv.optional(),
        typeIds: csv.optional(),
        vendorIds: csv.optional(),
        text: z.string().optional(),
        mine: bool.optional(),
        onlyWorkable: bool.optional(),
        sort: z.string().optional(),
        direction: z.string().optional(),
        page: page.optional(),
      })
      .loose(),
    response: list("A detail."),
  },
  "POST /jobs": {
    tag: "Jobs",
    summary: "Create a detail",
    description: "A detail with the same vendor, place, start and end as one not canceled or declined is refused (409) as a duplicate, so a retried request makes one detail. Send `allowDuplicate: true` to create it anyway.",
    body: jobBody.extend({ allowDuplicate }),
    response: record("The detail."),
    status: 201,
  },
  "POST /jobs/series": {
    tag: "Jobs",
    summary: "Create a detail on several dates, as one series",
    description: "The detail fields of `POST /jobs`, plus `dates` (agency days, YYYY-MM-DD, at most the form's limit). `startAt` and `endAt` give the wall-clock times used on every date. One detail per date, all in one new series, in date order; any failing date creates nothing and the message names it. A date that repeats a live detail (same vendor, place, start and end) is refused as for `POST /jobs`, unless `allowDuplicate` is true.",
    body: jobBody.extend({ dates: z.array(text), startAt: text, endAt: text, allowDuplicate }),
    response: list("A detail."),
    status: 201,
  },
  "GET /jobs/{id}": {
    tag: "Jobs",
    summary: "One detail",
    description: "`{id}` is the detail's id or its number, as shown in the app (`9` for Detail #9). A detail the caller may not see answers 404 either way.",
    detailNumber: true,
    response: record("The detail with positions, safety and attachments."),
  },
  "PATCH /jobs/{id}": { tag: "Jobs", summary: "Change a detail", description: "`?scope=series` applies it to this and later details in the series.", query: z.object({ scope: z.enum(["one", "series"]).optional() }).loose(), body: jobBody, response: record("The detail.") },
  "POST /jobs/{id}/cancel": {
    tag: "Jobs",
    summary: "Cancel a detail",
    description: "Late cancellation pay is decided by the server from who cancels and when. `cause` \"vendor\" records the vendor's own cancellation (coordinators and admins); a payment hold is read from the detail's lock, so \"vendor_hold\" changes nothing. `applyLateCancelPay` pays the people signed up on a locked detail whose hold came before the late window. A deputy who manages the vendor cancelling inside the vendor cutoff (`vendorCancelUntilHours`), or a detail they are signed up on when the cancel would pay late cancellation, gets a pending cancellation request back instead, for a coordinator to decide. Tell them apart by the record: a canceled detail has `state` \"canceled\"; a request has `status` \"pending\" and the detail stays on.",
    body: z.object({ reason: text, cause: z.enum(["vendor_hold", "vendor"]).optional(), applyLateCancelPay: z.boolean().optional() }),
    response: record("The detail, or the pending cancellation request."),
  },
  "POST /jobs/{id}/reactivate": {
    tag: "Jobs",
    summary: "Reactivate a canceled detail",
    description:
      "Coordinators and admins, before the detail ends. It returns to its state before the cancel under the normal release rules; no sign-up is restored. The reason is required and stays with staff. No late cancel happened, so the detail's late-cancel pay is canceled.",
    body: z.object({ reason: text }),
    response: record("The detail."),
  },
  "POST /jobs/{id}/hold": {
    tag: "Jobs",
    summary: "Hold a detail",
    description: "It leaves the open lists and takes no new sign-ups; people already on it keep their spots and are not alerted. `scope` `series` also holds the later details of its series. Already held or closed details are skipped.",
    body: z.object({ scope: z.enum(["one", "series"]).default("one") }),
    response: list("A held detail."),
  },
  "POST /jobs/{id}/assign": {
    tag: "Jobs",
    summary: "Put a person on a detail",
    description: "Coordinators and admins, and vendor managers for their vendors. `positionId` is one of the detail's positions. The sign-up rules apply unless `overrideReason` is given (audited). `notify` (default true) alerts the person.",
    body: z.object({ positionId: text, userId: text, overrideReason: optText, notify: z.boolean().default(true) }),
    response: record("The assignment."),
    status: 201,
  },
  "POST /jobs/{id}/release-hold": { tag: "Jobs", summary: "Release a held detail", response: record("The detail.") },
  "GET /jobs/{id}/quote": {
    tag: "Billing",
    summary: "A quote PDF for a detail before it happens",
    description:
      "Coordinators and admins. A cover page with a line and an amount for each deputy signed up and each vacant position (the detail's full hours at the position's rate), then for each deputy the invoice they would send if they worked their planned times, titled Quote. Not for a canceled detail or one that has ended. With `w9=1` each deputy's W-9 that an invoice would carry follows their page (each read audited); it is refused while the agency does not use W-9s, adds no W-9 while they are kept outside Signal 90, and API keys need the w9 scope. Every print is audited.",
    can: "invoice.quote",
    hideForbidden: true,
    query: z.object({ w9: z.enum(["0", "1"]).optional() }).loose(),
    response: file("application/pdf", "The quote."),
  },
  "POST /jobs/{id}/signup": {
    tag: "Jobs",
    summary: "Sign up for a detail",
    description: "Without `jobPositionId` the first position the caller can take is used.",
    body: z.object({ jobPositionId: text.optional(), warningVersion: z.number().int(), plannedStartAt: text.optional(), plannedEndAt: text.optional() }),
    response: record("The assignment."),
  },
  "POST /jobs/{id}/ops-plan": {
    tag: "Jobs",
    summary: "Submit or add the detail's ops plan",
    description: "The detail's Incident Commander, or a coordinator or admin. Each upload is a new version. With mode agreed (coordinators and admins only, notes required) the version is saved as agreed.",
    form: { file: "A PDF, DOCX or DOC up to 20 MB.", mode: "review (default) or agreed.", notes: "Who approved the plan and how. Required with mode agreed." },
    response: record("The version."),
    status: 201,
  },
  "POST /jobs/{id}/attachments": {
    tag: "Jobs",
    summary: "Attach a contract to one detail",
    form: { label: "What the contract is.", file: "A PDF, DOCX, JPG or PNG up to 20 MB.", url: "Or an https link instead of a file." },
    response: record("The attachment."),
    status: 201,
  },
  "POST /jobs/{id}/documents": {
    tag: "Jobs",
    summary: "Add a document for deputies to one detail",
    description: "Coordinators, admins and the detail's vendor. A PDF the deputies can open from the detail, such as a security log form or a site map. Never a contract.",
    form: { file: "A PDF up to 20 MB.", label: "Optional. What it is, as it shows on the detail; the file name when blank." },
    response: record("The attachment."),
    status: 201,
  },
  "DELETE /jobs/{id}/documents/{attachmentId}": {
    tag: "Jobs",
    summary: "Remove a document for deputies from one detail",
    description: "Coordinators, admins and the detail's vendor. Contracts are not removed here.",
    response: ok,
  },
  "GET /files/{id}": {
    tag: "Files",
    summary: "Open a stored file",
    ownPages: true,
    description: "Coordinators and admins: a file Management, Files lists (never a W-9 or the agency logo in use). PDFs and PNG, JPEG, GIF or WebP images are shown inline; any other type downloads.",
    hideForbidden: true,
    response: file("application/octet-stream", "The file."),
  },
  "GET /jobs/{id}/attachments/{attachmentId}/file": {
    tag: "Jobs",
    summary: "Download a detail's attachment",
    description: "Coordinators, admins and the detail's vendor. Personnel see non-contract attachments only.",
    hideForbidden: true,
    response: file("application/octet-stream", "The file."),
  },

  // Assignments and billing
  "POST /assignments/{id}/remove": {
    tag: "Jobs",
    summary: "Take a person off a detail",
    description: "Staff, and vendor managers for their vendors, with a comment the person sees. Only a coordinator or admin takes an assistant coordinator off a detail: otherwise 403.",
    body: z.object({ comment: text }),
    response: record("The assignment."),
  },
  "POST /assignments/{id}/bill": {
    tag: "Billing",
    summary: "Bill a worked detail",
    description: "`attachW9: true` attaches the payee's W-9 and confirms sending it. Without it no W-9 goes.",
    hideForbidden: true,
    body: z.object({ startAt: text, endAt: text, changeReason: text.optional(), attachW9: z.boolean().optional(), paidOnSpot: z.object({ methodId: text, reference: text.optional() }).optional() }),
    response: record("The invoice."),
  },
  "GET /billing/history": {
    tag: "Billing",
    summary: "Billing history",
    query: z.object({ from: agencyDate("start").optional(), to: agencyDate("end").optional(), vendorId: text.optional(), payeeUserId: text.optional() }).loose(),
    response: anything("Totals, a monthly chart and the list."),
  },
  "GET /billing/history/export": {
    tag: "Billing",
    summary: "Billing history as CSV",
    ownPages: true,
    query: z.object({ from: agencyDate("start").optional(), to: agencyDate("end").optional(), vendorId: text.optional(), payeeUserId: text.optional() }).loose(),
    response: file("text/csv", "The list."),
  },
  "POST /billing/invoices/{id}/close": { tag: "Billing", summary: "Close an invoice as paid or written off", body: z.object({ outcome: z.enum(["paid", "written_off"]), reason: text.optional() }), response: record("The invoice.") },
  "POST /billing/invoices/{id}/mark-paid": { tag: "Billing", summary: "The deputy marks an invoice paid", hideForbidden: true, body: payment, response: record("The invoice.") },
  "POST /billing/invoices/{id}/vendor-mark-paid": { tag: "Billing", summary: "The vendor marks an invoice paid", hideForbidden: true, body: payment, response: record("The invoice.") },
  "GET /billing/invoices/{id}/timeline": { tag: "Billing", summary: "An invoice's timeline", hideForbidden: true, response: anything("The invoice's events, oldest first (a vendor sees only the events shown to vendors).") },
  "GET /invoices/review": { tag: "Billing", summary: "Invoices waiting for review", response: list("An invoice.") },
  "POST /invoices/{id}/approve": {
    tag: "Billing",
    summary: "Approve an invoice",
    description: "`send: false` approves it without sending (status approved_unsent: no email, no batch, the vendor does not see it). Left out, the vendor's emailApprovedInvoices setting decides. `attachW9: true` attaches the payee's W-9 and confirms sending it.",
    body: z.object({ send: z.boolean().optional(), attachW9: z.boolean().optional(), confirmW9 }).loose().optional(),
    response: record("The invoice."),
  },
  "POST /invoices/{id}/resend": {
    tag: "Billing",
    summary: "Resend an invoice already sent",
    description: "Coordinators and admins. Goes to the vendor's billing emails, plus `alsoTo` when given (not saved). A paid invoice resends its paid version. The revision and response times do not change. Refused while outgoing email is paused; nothing is queued.",
    body: z.object({ alsoTo: z.string().optional(), confirmW9 }).loose().optional(),
    response: z.object({ to: z.array(z.string()) }),
  },
  "POST /invoices/{id}/send": {
    tag: "Billing",
    summary: "Send an invoice approved without sending",
    description: "Follows the normal send path: emailed now, or queued for the vendor's next batch. Refused while outgoing email is paused; nothing is marked sent.",
    body: z.object({ confirmW9 }).loose().optional(),
    response: record("The invoice."),
  },
  "POST /invoices/{id}/edit": {
    tag: "Billing",
    summary: "Edit an invoice under review",
    description: "Also an invoice paid on the spot and queued for the next send, until it is sent: it stays paid, and the vendor gets the corrected copy with the batch. A sent invoice is emailed again as revised.",
    body: z.object({ confirmW9, startAt: text.optional(), endAt: text.optional(), rateCents: z.number().optional(), minimumBillableMinutes: z.number().optional(), reason: text.optional(), rateOverrideReason: text.optional() }),
    response: record("The invoice."),
  },
  "POST /invoices/{id}/send-back": {
    tag: "Billing",
    summary: "Send an invoice back to the deputy",
    description: "Also an invoice paid on the spot and queued for the next send, until it is sent: its payment record is cleared, and the deputy records the payment again when billing again.",
    body: z.object({ comment: text.optional() }).loose().optional(),
    response: record("The invoice."),
  },
  "POST /invoices/{id}/take-out-of-send": {
    tag: "Billing",
    summary: "Take a queued invoice out of the next send",
    description: "Coordinators, admins and assistant coordinators, never on their own invoice. An unpaid invoice goes back to review (status pending_review); one paid on the spot stays paid and closed and is not sent to the vendor. Refused once its batch has been sent.",
    response: record("The invoice."),
  },
  "GET /invoices/{id}/pdf": { tag: "Billing", summary: "An invoice PDF", description: "`{id}` is the invoice's id or its number (ED-000004).", invoiceNumber: true, hideForbidden: true, response: file("application/pdf", "The invoice.") },

  // Calendar and planning
  "GET /calendar.ics": { tag: "Planning", summary: "A personal calendar feed", description: "The token in the link is the only credential.", public: true, query: z.object({ token: text.optional() }).loose(), response: file("text/calendar", "The feed.") },
  "GET /me/calendar-busy": { tag: "Planning", summary: "Busy times from the linked calendar", response: list("A busy time.") },
  "GET /me/calendar-feed": { tag: "Planning", summary: "Whether a calendar link is set", response: anything("Status; the link itself is never returned.") },
  "PUT /me/calendar-feed": { tag: "Planning", summary: "Set or remove the calendar link", body: z.object({ url: z.string().nullable() }), description: "A new link is imported at once, with the same once-per-15-minutes limit as Sync now; `waitMessage` says when it can sync again.", response: z.object({ ok: z.literal(true), connected: z.boolean(), lastFetchedAt: text.nullable(), lastError: text.nullable(), waitMessage: text.nullable() }) },
  "POST /me/calendar-feed/sync": { tag: "Planning", summary: "Sync the linked calendar now", response: anything("The sync result.") },
  "GET /me/earnings-goal": { tag: "Planning", summary: "The earnings goal and progress", response: anything("Goal progress.") },
  "PUT /me/earnings-goal": { tag: "Planning", summary: "Set the earnings goal", body: z.object({ monthlyCents: z.number().int().nullable() }), response: anything("Goal progress.") },
  "GET /me/hidden-vendors": { tag: "Planning", summary: "Hidden vendors", response: list("A hidden vendor.") },
  "POST /me/hidden-vendors": { tag: "Planning", summary: "Hide a vendor", body: z.object({ vendorId: text }), response: ok, status: 201 },
  "DELETE /me/hidden-vendors/{vendorId}": { tag: "Planning", summary: "Show a hidden vendor again", response: ok },
  "GET /me/schedule-exceptions": { tag: "Planning", summary: "Work schedule exceptions", response: list("An exception.") },
  "POST /me/schedule-exceptions": {
    tag: "Planning",
    summary: "Add a schedule exception",
    body: z.object({ date: text.meta({ description: "Agency date YYYY-MM-DD." }), kind: z.enum(["off", "extra"]), shiftStart: text.optional(), shiftEnd: text.optional() }),
    response: record("The exception."),
    status: 201,
  },
  "DELETE /me/schedule-exceptions/{id}": { tag: "Planning", summary: "Remove a schedule exception", response: ok },
  "GET /me/work-schedule": { tag: "Planning", summary: "The work schedule", response: anything("The schedule, or null.") },
  "PUT /me/work-schedule": {
    tag: "Planning",
    summary: "Set the work schedule",
    body: z
      .object({ kind: z.enum(["weekly", "rotation"]), weekdays: z.array(z.number().int()).optional(), cycle: text.optional(), anchorDate: text.optional(), shiftStart: text, shiftEnd: text, bufferMinutes: z.number().int(), active: z.boolean().optional() })
      .nullable(),
    response: anything("The schedule."),
  },

  // Profile
  "PUT /me/maps-app": { tag: "Profile", summary: "Choose the maps app", body: z.object({ app: z.enum(["google", "apple", "osm", "ask"]) }), response: z.object({ app: text }) },
  "GET /me/session": {
    tag: "Profile",
    summary: "When this sign-in ends",
    description: "When this sign-in ends, whether it is an untrusted (12-hour) one, and whether another hour can be added. Sign-ins only, not API keys.",
    response: z.object({ expiresAt: text, untrusted: z.boolean(), canExtend: z.boolean() }),
  },
  "POST /me/session": {
    tag: "Profile",
    summary: "Stay signed in another hour",
    description: "Adds an hour to an untrusted sign-in, up to 10 hours past its first 12. A trusted device's sign-in is never extended. Sign-ins only, not API keys.",
    response: z.object({ expiresAt: text, untrusted: z.boolean(), canExtend: z.boolean() }),
  },
  "PUT /me/theme": { tag: "Profile", summary: "Choose day or night", body: z.object({ theme: z.enum(["day", "night", "system"]) }), response: z.object({ theme: text }) },
  "GET /me/w9": {
    tag: "Profile",
    summary: "Download or view your W-9",
    ownPages: true,
    description: "Your latest W-9, or one from your history by its id (`w9`). With `inline=1` it answers inline for the in-page viewer: no-store, nosniff and a sandboxing content security policy without scripts. Every read is audited. API keys need the w9 scope.",
    w9: true,
    hideForbidden: true,
    query: W9_FILE_QUERY,
    response: file("application/pdf", "The W-9."),
  },
  "POST /me/w9": {
    tag: "Profile",
    summary: "Upload your W-9",
    description: "Stored encrypted; it becomes your latest W-9, pending review. Refused while the agency does not use W-9s or keeps them outside Signal 90. API keys need the w9 scope.",
    w9: true,
    form: { file: "A PDF up to 20 MB." },
    response: z.object({ uploadedAt: text }),
  },

  // Deputy notes
  "GET /deputy-notes": { tag: "Deputy notes", summary: "Approved notes for a detail", query: z.object({ jobId: text }).loose(), response: list("A note.") },
  "POST /deputy-notes": { tag: "Deputy notes", summary: "Submit a note", body: z.object({ jobId: text, body: text, scope: z.enum(["vendor", "location"]) }), response: record("The note."), status: 201 },
  "PATCH /deputy-notes/{id}": { tag: "Deputy notes", summary: "Edit a note", body: z.object({ body: text }), response: record("The note.") },
  "POST /deputy-notes/{id}/review": { tag: "Deputy notes", summary: "Approve or deny a note", body: z.object({ decision: z.enum(["approve", "deny"]), editedBody: text.optional(), comment: text.optional() }), response: record("The note.") },
  "POST /deputy-notes/{id}/retire": { tag: "Deputy notes", summary: "Retire a note", response: record("The note.") },

  // Geocoding
  "GET /geocode": {
    tag: "Places",
    summary: "Look an address up",
    description: "On the agency's map provider: OpenStreetMap, or Google when an admin chose it. `osm=1` asks OpenStreetMap whatever the provider (the address field sends it when its Google map fell back, so maps and lookups stay together).",
    query: z.object({ q: z.string().optional(), osm: z.enum(["1"]).optional() }).loose(), response: z.object({ status: z.enum(["match", "none", "unavailable"]), match: z.unknown() }) },

  // Messages
  "GET /messages": { tag: "Messages", summary: "Inbox", query: z.object({ text: z.string().optional(), unreadOnly: bool.optional(), page: page.optional() }).loose(), response: anything("A page of the inbox.") },
  "POST /messages": {
    tag: "Messages",
    summary: "Send a message",
    description: "Coordinators and admins may add `ack` to ask every recipient to acknowledge it: an optional `dueOn` (YYYY-MM-DD, agency time) and `lockSignups`, which needs a due date.",
    body: z.object({
      audiences: z.array(audience),
      subject: text,
      body: text,
      jobId: text.optional(),
      replyToMessageId: text.optional(),
      ack: z.object({ dueOn: z.string().nullable().optional(), lockSignups: z.boolean().optional() }).optional(),
    }),
    response: record("The message."),
    status: 201,
  },
  "GET /messages/pending-acknowledgements": { tag: "Messages", summary: "Messages waiting for your acknowledgement", response: anything("Oldest first.") },
  "POST /messages/{id}/acknowledge": { tag: "Messages", summary: "Acknowledge a message (final)", response: anything("The acknowledgement time.") },
  "GET /messages/{id}/acknowledgements": {
    tag: "Messages",
    summary: "Who acknowledged a message",
    ownPages: true,
    description: "Coordinators and admins. `format=csv` downloads the list.",
    query: z.object({ format: z.enum(["json", "csv"]).optional() }).loose(),
    response: anything("Acknowledged N of M, with each person."),
  },
  "POST /messages/{id}/acknowledgements/remind": { tag: "Messages", summary: "Remind the recipients who have not acknowledged a message", response: anything("How many were reminded.") },
  "GET /messages/{id}": { tag: "Messages", summary: "One message", response: record("The message.") },
  "POST /messages/coordinators": { tag: "Messages", summary: "Message the coordinators about a detail", body: z.object({ jobId: text, body: text }), response: record("The message."), status: 201 },
  "POST /messages/hide": { tag: "Messages", summary: "Remove messages from the inbox", body: z.object({ ids }), response: ok },
  "POST /messages/read": { tag: "Messages", summary: "Mark messages read or unread", body: z.object({ ids, read: z.boolean().optional() }), response: ok },
  "GET /messages/sent": { tag: "Messages", summary: "Sent messages", query: z.object({ page: page.optional() }).loose(), response: anything("A page of sent messages.") },

  // Audit log
  "POST /audit/export": {
    tag: "Audit",
    summary: "Export audit log entries as CSV",
    description:
      "Coordinators and admins. `query` takes the audit log page's filters (by, about, group, detail, vendor, invoice, range, from, to, q, system, order); `ids` limits it to chosen entries. Streamed. Secrets and W-9 contents are never included. Audited.",
    readOnly: true,
    body: auditSelection,
    response: file("text/csv", "The entries."),
  },
  "POST /audit/print": {
    tag: "Audit",
    summary: "Print an Audit Record PDF",
    description: `The same selection as the export. Over ${LARGE_PRINT} entries it needs \`confirmLarge\`. The record is kept with its ID and SHA-256 integrity code for verification, so an API key needs the write scope. Audited.`,
    body: auditSelection.extend({ confirmLarge: z.boolean().optional() }),
    response: file("application/pdf", "The Audit Record."),
  },
  "POST /audit/verify": {
    tag: "Audit",
    summary: "Check a printed Audit Record against the audit log",
    description: "Admins. The record ID (AR-000012) and, optionally, the integrity code printed on it.",
    readOnly: true,
    body: z.object({ recordId: text, integrity: z.string().nullable().optional() }),
    response: anything("Whether the record still matches."),
  },

  // Ops plans
  "GET /ops-plans/versions/{id}/file": { tag: "Ops plans", summary: "Download an ops plan version", hideForbidden: true, response: file("application/octet-stream", "The ops plan.") },

  // Reports
  "GET /reports/earnings": { tag: "Reports", summary: "Earnings dashboard", query: z.object({ userId: text.optional() }).loose(), response: anything("Earnings.") },
  "POST /reports/run": { tag: "Reports", summary: "Run a report", readOnly: true, body: reportSpec, response: anything("The report rows and totals.") },
  "POST /reports/export": { tag: "Reports", summary: "Export a report", readOnly: true, body: reportSpec.extend({ format: z.enum(["csv", "pdf"]) }), response: file("text/csv", "CSV or PDF.") },
  "GET /reports/roster": {
    tag: "Reports",
    summary: "Detail roster",
    description: "Coordinators and admins. Every detail from `from` to `to` (agency days, both included; requested and declined left out), with each person who worked it or is signed up, their hours and pay (the invoice total once billed, otherwise an estimate), as CSV or PDF.",
    readOnly: true,
    ownPages: true,
    query: z.object({ from: z.string(), to: z.string(), vendor: z.string().optional(), format: z.enum(["csv", "pdf"]) }).loose(),
    response: file("text/csv", "CSV or PDF."),
  },
  "GET /reports/saved": { tag: "Reports", summary: "Saved reports", response: list("A saved report.") },
  "POST /reports/saved": { tag: "Reports", summary: "Save a report", body: reportSpec.extend({ name: text }), response: record("The saved report."), status: 201 },
  "DELETE /reports/saved/{id}": { tag: "Reports", summary: "Delete a saved report", response: z.object({ id: text }) },
  "POST /reports/saved/{id}/run": { tag: "Reports", summary: "Run a saved report", readOnly: true, body: period.optional(), response: anything("The report rows and totals.") },
  "POST /reports/saved/{id}/export": { tag: "Reports", summary: "Export a saved report", readOnly: true, body: period.extend({ format: z.enum(["csv", "pdf"]) }), response: file("text/csv", "CSV or PDF.") },
  "GET /reports/tax/{year}": { tag: "Reports", summary: "Payment summary for a tax year", query: z.object({ userId: text.optional() }).loose(), response: anything("The summary.") },
  "GET /reports/tax/{year}/export": { tag: "Reports", summary: "Export a tax year summary", ownPages: true, query: z.object({ userId: text.optional(), format: z.enum(["csv", "pdf"]) }).loose(), response: file("text/csv", "CSV or PDF.") },

  // Users
  "GET /users": { tag: "Users", summary: "Users", response: list("A user.") },
  "POST /users": {
    tag: "Users",
    summary: "Invite a user",
    description:
      "Optional `shiftTeamId` and `shiftTimeId` put a staff member on an agency shift: give both or neither. Vendor accounts have no shift. `useAgencyAddress: true` copies the agency's address into a staff member's mailing address once; left out, the address starts blank. `role` is `admin`, `coordinator`, `assistant_coordinator`, `personnel` or `vendor`. An assistant coordinator can create only deputy accounts (`personnel`); any other role is 403.",
    body: z.object({ email: text, name: text, phone: z.string().nullable().default(null), role: z.enum(["admin", "coordinator", "assistant_coordinator", "personnel", "vendor"]), rankId: z.string().nullable().default(null), badgeNumber: z.string().nullable().default(null), qualificationIds: ids.optional(), shiftTeamId: z.string().nullable().optional(), shiftTimeId: z.string().nullable().optional(), useAgencyAddress: z.boolean().optional() }),
    response: record("The user."),
    status: 201,
  },
  "PATCH /users/{id}": {
    tag: "Users",
    summary: "Change a user",
    description: "An assistant coordinator can change only deputy, assistant coordinator and vendor login accounts, and cannot change a role: otherwise 403.",
    body: z.object({ name: text, phone: z.string().nullable(), role: z.enum(["admin", "coordinator", "assistant_coordinator", "personnel", "vendor"]), rankId: z.string().nullable(), badgeNumber: z.string().nullable(), mailingAddress: z.string().nullable() }).partial(),
    response: record("The user."),
  },
  "POST /users/bulk/preview": {
    tag: "Users",
    summary: "Preview a bulk change",
    description: "Coordinators and admins. Changes nothing: who the change applies to and what changes, and who is skipped and why.",
    readOnly: true,
    body: z.object({ ids, action: bulkAction }),
    response: anything("The people to change (`apply`) and the people skipped with the reason (`skip`)."),
  },
  "POST /users/bulk": {
    tag: "Users",
    summary: "Change many users at once",
    description:
      "Coordinators and admins, up to 500 people. Add or remove a special flag, change the rank or role (with a reason), send a password reset email or resend the invite. Each person changes in a transaction of their own; people the change does not apply to, or a rule blocks, are skipped with the reason. Every change is audited per person under one `bulkId`. Changing to or from admin is admins only; nobody changes their own role; the last admin stays. Assistant coordinators change only deputy and assistant coordinator accounts and no roles.",
    body: z.object({ ids, action: bulkAction }),
    response: anything("`bulkId`, the people `changed` and the people `skipped` with the reason."),
  },
  "POST /users/{id}/password-reset": {
    tag: "Users",
    summary: "Send a password reset email",
    description: "The standard reset email. Refused for a turned-off account; admins only for an admin account; limited per account like Forgot password. Audited.",
    response: ok,
  },
  "POST /users/{id}/email": {
    tag: "Users",
    summary: "Change someone's sign-in email",
    description:
      "Coordinators and admins; only admins change an admin's, and nobody their own: otherwise 403. The address is trimmed and lowercased, and one another account has is 400. Every invite and password reset link already sent stops working. Someone who never set a password gets a new invite at the new address unless `sendInvite` is false; someone with a password is told at the old and the new address. Every sign-in of the account ends. Audited.",
    body: z.object({ email: text, sendInvite: z.boolean().default(true) }),
    response: record("The user."),
  },
  "POST /users/{id}/sign-out": {
    tag: "Users",
    summary: "Sign someone out everywhere",
    description: "Ends every open session of the account. Not your own. Audited.",
    response: z.object({ sessionsEnded: z.number().int() }),
  },
  "GET /users/{id}/deactivate/preview": {
    tag: "Users",
    summary: "Checklist before someone leaves",
    description: "Changes nothing. Sign-ups on details after the last day (removed on deactivation), worked details not yet billed, and invoices vendors still owe the person.",
    query: z.object({ lastDay: lastDay }),
    response: departureLists("upcoming"),
  },
  "POST /users/{id}/deactivate": {
    tag: "Users",
    summary: "Deactivate someone who leaves",
    description: "Turns the account off with a reason and last day. Sign-ups on details after the last day are removed (backups are offered the spots or they reopen); unbilled work and unpaid invoices stay and are returned.",
    body: z.object({ reason: text, lastDay }),
    response: z.object({ user: record("The user.") }).extend(departureLists("removed").shape),
  },
  "POST /users/{id}/reactivate": {
    tag: "Users",
    summary: "Reactivate a user",
    description: "Turns a deactivated account back on. Old sign-ups are not restored; calendar feeds and API keys stay revoked.",
    body: z.object({ reason: text }),
    response: record("The user."),
  },
  "POST /users/{id}/suspension": {
    tag: "Users",
    summary: "Suspend a user",
    body: z.object({ reason: text, until: agencyDate("start").nullable().optional().transform((v) => v ?? null).meta({ description: "A date (from agency midnight) or timestamp; null or left out for no end." }), removeFutureAssignments: z.boolean().optional() }),
    response: record("The user."),
  },
  "GET /users/{id}/managed-vendors": { tag: "Users", summary: "Vendors a deputy manages", description: "Coordinators and admins.", response: z.object({ vendorIds: z.array(text) }) },
  "PUT /users/{id}/managed-vendors": {
    tag: "Users",
    summary: "Set the vendors a deputy manages",
    description: "Coordinators and admins. For these vendors only, the deputy creates, edits, staffs, holds, releases, cancels and reactivates details, decides the vendor's requests and keeps its locations and site contacts. Only a deputy (personnel) can manage vendors; an empty list clears it. Audited.",
    body: z.object({ vendorIds: z.array(text) }),
    response: z.object({ vendorIds: z.array(text) }),
  },
  "DELETE /users/{id}/suspension": { tag: "Users", summary: "Lift a suspension", response: record("The user.") },
  "GET /users/{id}/w9": {
    tag: "Users",
    summary: "Download or view a person's W-9",
    ownPages: true,
    description: "The owner, coordinators and admins. The latest W-9, or one from the person's history by its id (`w9`). With `inline=1` it answers inline for the in-page viewer: no-store, nosniff and a sandboxing content security policy without scripts. Every read and view is audited. API keys need the w9 scope.",
    w9: true,
    hideForbidden: true,
    query: W9_FILE_QUERY,
    response: file("application/pdf", "The W-9."),
  },
  "POST /users/{id}/w9": {
    tag: "Users",
    summary: "Upload a W-9 for a person",
    description: "Coordinators and admins. Stored encrypted; it becomes the person's latest W-9, pending review. Refused while the agency does not use W-9s or keeps them outside Signal 90. API keys need the w9 scope.",
    w9: true,
    form: { file: "A PDF up to 20 MB." },
    response: z.object({ id: text, status: text, uploadedAt: text }),
  },
  "GET /w9/files": {
    can: "w9.review",
    tag: "Users",
    summary: "Download every stored W-9 as a zip",
    description:
      "Coordinators and admins, in any W-9 mode while stored W-9 files remain. One PDF per stored W-9 file, current and history, named by person and signed date (\"W-9 Jordan Example, signed 2026-03-02.pdf\"), streamed. Files already deleted are left out. A file still marked stored but missing from storage is named in a last entry, \"Missing W-9 files.txt\". Each file read is audited as a W-9 read, and a download that reaches the end of the zip is recorded as finished: the stored files can be deleted only once a finished download holds each of them.",
    w9: true,
    ownPages: true,
    response: file("application/zip", "A zip of every stored W-9."),
  },
  "GET /w9-requests": { tag: "Users", summary: "W-9 renewal requests", description: "Coordinators and admins. Newest first, with counts of people done, pending review, rejected and missing.", response: list("A request.") },
  "POST /w9-requests": {
    tag: "Users",
    summary: "Ask for a new W-9",
    description: "Coordinators and admins. After the due date (an agency date), each person asked without a W-9 uploaded since and approved is sign-up locked. Each is notified, with reminders a week and a day before.",
    body: z.object({
      audience: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("everyone") }),
        z.object({ kind: z.literal("users"), userIds: z.array(text) }),
        z.object({ kind: z.literal("rank"), rankId: text }),
        z.object({ kind: z.literal("flag"), qualificationId: text }),
      ]),
      dueOn: text.meta({ description: "YYYY-MM-DD, after today." }),
      note: optText,
    }),
    response: record("The request."),
    status: 201,
  },
  "PUT /users/{id}/hire-date": {
    tag: "Users",
    summary: "Set or clear a person's date of hire",
    description: "Coordinators and admins. `hireDate` is YYYY-MM-DD, not in the future and 1950 or later, or null to clear it. Audited.",
    body: z.object({ hireDate: z.string().nullable() }),
    response: z.object({ id: text, hireDate: z.string().nullable() }),
  },
  "POST /users/{id}/w9/received": {
    tag: "Users",
    summary: "Record a W-9 received outside Signal 90",
    description: "Coordinators and admins, only while the agency keeps W-9s outside Signal 90. Records the person's W-9 as on file, signed on `signedOn` (YYYY-MM-DD, not in the future), with no file, as the Received form on their W-9 card does. It becomes their latest W-9, approved. The person is notified; audited.",
    body: z.object({ signedOn: text }),
    response: z.object({ id: text, status: text, signedOn: text }),
    status: 201,
  },
  "POST /users/{id}/w9/review": {
    tag: "Users",
    summary: "Approve or reject a person's W-9",
    description: "Coordinators and admins, for the person's latest W-9 while it is pending. Approve with the signature date (YYYY-MM-DD), which cannot be in the future; reject with a reason. The person is notified; audited.",
    body: z.discriminatedUnion("decision", [
      z.object({ decision: z.literal("approve"), signedOn: text }),
      z.object({ decision: z.literal("reject"), reason: text }),
    ]),
    response: z.object({ id: text, status: text, signedOn: optText, rejectReason: optText }),
  },

  // Vendors
  "GET /vendors": { tag: "Vendors", summary: "Vendors", query: z.object({ active: bool.optional(), typeId: text.optional() }).loose(), response: list("A vendor.") },
  "POST /vendors": {
    tag: "Vendors",
    summary: "Add a vendor",
    description: "`minimumBillableMinutes` is in minutes, 0 to 1440: shorter details for this vendor are billed at this length. Null or left out uses the agency minimum. `invoiceSendSchedule`, `emailApprovedInvoices` and `requiresCurrentYearW9` are applied on create too: the schedule must be null or one of the listed values and the other two must be booleans, or the request is refused with 400.",
    body: vendorCreate,
    response: record("The vendor."),
    status: 201,
  },
  "PATCH /vendors/{id}": { tag: "Vendors", summary: "Change a vendor", description: "Vendor fields, or `{ active }` alone to deactivate or reactivate. While a vendor is inactive, its vendor logins cannot sign in and their sessions and API keys stop working. This records no reason and cancels no details; Deactivate on the vendor page does both. `minimumBillableMinutes` is in minutes, 0 to 1440; null uses the agency minimum.", body: vendorBody.extend({ active: z.boolean().optional() }), response: record("The vendor.") },
  "GET /vendors/{id}/documents": { tag: "Vendors", summary: "A vendor's contracts and documents", response: list("A document.") },
  "POST /vendors/{id}/documents": {
    tag: "Vendors",
    summary: "Add a contract or document",
    form: { kind: "contract or other", label: "What it is.", signedOn: "Agency date YYYY-MM-DD.", expiresOn: "Agency date YYYY-MM-DD.", file: "A PDF, DOCX, JPG or PNG up to 20 MB.", url: "Or an https link instead of a file." },
    response: record("The document."),
    status: 201,
  },
  "GET /vendors/{id}/documents/{documentId}/file": {
    tag: "Vendors",
    summary: "Download a vendor document",
    description: "That vendor's own users, deputies who manage the vendor, coordinators and admins.",
    hideForbidden: true,
    response: file("application/octet-stream", "The file."),
  },
  "GET /vendors/{id}/locations": { tag: "Vendors", summary: "A vendor's locations", query: z.object({ includeInactive: bool.optional() }).loose(), response: list("A location.") },
  "POST /vendors/{id}/locations": { tag: "Vendors", summary: "Add a location", body: locationCreate, response: record("The location."), status: 201 },
  "PATCH /vendors/{id}/locations/{locationId}": { tag: "Vendors", summary: "Change a location", hideForbidden: true, body: locationBody, response: record("The location.") },
  "PUT /vendors/{id}/locations/{locationId}/active": { tag: "Vendors", summary: "Deactivate or reactivate a location", hideForbidden: true, body: z.object({ active: z.boolean() }), response: record("The location.") },
  "PUT /vendors/{id}/locations/{locationId}/pin": { tag: "Vendors", summary: "Place a location's map pin", body: z.object({ lat: z.number(), lng: z.number() }), response: record("The location.") },
  "GET /vendors/{id}/contacts": { tag: "Vendors", summary: "A vendor's site contacts", description: "The people deputies ask for on site, offered on the detail forms. Active ones by name, unless `includeInactive`.", query: z.object({ includeInactive: bool.optional() }).loose(), response: list("A site contact.") },
  "POST /vendors/{id}/contacts": { tag: "Vendors", summary: "Add a site contact", description: "Coordinators, admins and the vendor's own users. Name and a 10-digit US phone are required; email and notes are optional.", body: vendorContactCreate, response: record("The site contact."), status: 201 },
  "PATCH /vendors/{id}/contacts/{contactId}": { tag: "Vendors", summary: "Change a site contact", hideForbidden: true, body: vendorContactCreate.partial(), response: record("The site contact.") },
  "PUT /vendors/{id}/contacts/{contactId}/active": { tag: "Vendors", summary: "Deactivate or reactivate a site contact", hideForbidden: true, description: "Site contacts are never deleted; a deactivated one is no longer offered on new details.", body: z.object({ active: z.boolean() }), response: record("The site contact.") },
  "POST /vendors/{id}/logins": { tag: "Vendors", summary: "Add a vendor login", body: z.object({ email: text, name: text }), response: record("The user."), status: 201 },
  "POST /vendors/{id}/payment-hold": { tag: "Vendors", summary: "Place a payment hold", body: z.object({ reason: text }), response: record("The vendor.") },
  "DELETE /vendors/{id}/payment-hold": { tag: "Vendors", summary: "Resolve a payment hold", body: z.object({ outcome: z.enum(["fix_coming", "handled"]), note: text.optional() }), response: record("The vendor.") },
  "POST /vendor-requests": {
    tag: "Vendors",
    summary: "A vendor requests a detail",
    description: "From a vendor, a `rate` in the request is refused unless the agency lets vendors set the rate; leave it blank for the default. A coordinator's rate is kept.",
    form: {
      request: "The request as JSON.",
      contractFile: "An optional contract file up to 20 MB.",
      documentFile: "Optional, up to five: a PDF for the deputies (a security log form, a site map), up to 20 MB together with the contract.",
    },
    response: z.object({ id: text, number: z.number().int(), count: z.number().int() }),
    status: 201,
  },
});

/** Every route definition, for the OpenAPI document. */
export function allRoutes(): RouteDef[] {
  return Object.values(routes) as RouteDef[];
}
