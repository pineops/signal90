import type { Actor, Role } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";

type Level = "personnel" | "assistant" | "coordinator" | "admin";
type Rule =
  | { min: Level }
  | { min: Level; ownerScoped: true }
  | { min: Level; vendorScoped?: true; managerScoped?: true }
  | { vendorOnly: true };

/**
 * `managerScoped`: a deputy who manages the vendor in `ctx.vendorId` may do it for that vendor only (owner decision
 * 2026-11-27). Every caller passes the vendor of the detail, request, location or contact it acts on.
 */

// Admin includes coordinator powers; coordinator includes assistant coordinator powers; assistant coordinator
// includes personnel powers.
// Vendors hold no tier and act only through vendor-scoped rules.
const RULES = {
  "job.read": { min: "personnel", vendorScoped: true },
  "job.create": { min: "assistant", managerScoped: true },
  "job.update": { min: "assistant", managerScoped: true },
  /** Add or remove a PDF for deputies on one detail, such as a security log form or a site map (owner decision 2026-12-06). */
  "job.document": { min: "assistant", vendorScoped: true, managerScoped: true },
  "job.cancel": { min: "assistant", managerScoped: true },
  "job.reactivate": { min: "assistant", managerScoped: true },
  /** Mark a detail Confidential or not (owner decision 2026-11-27): never a vendor manager. */
  "job.confidential": { min: "assistant" },
  "job.signup": { min: "personnel" },
  "job.backup": { min: "personnel" },
  "job.watch": { min: "personnel" },
  "assignment.cancelOwn": { min: "personnel", ownerScoped: true },
  /** Report a started detail the person was signed up for and did not work: a no-show (owner decision 2026-12-15). */
  "assignment.reportNotWorked": { min: "personnel", ownerScoped: true },
  "assignment.assign": { min: "assistant", managerScoped: true },
  "assignment.remove": { min: "assistant", managerScoped: true },
  "assignment.noShow": { min: "assistant" },
  "assignment.writeOff": { min: "assistant" },
  "invoice.billOwn": { min: "personnel", ownerScoped: true },
  "invoice.review": { min: "assistant" },
  "invoice.markPaidOwn": { min: "personnel", ownerScoped: true },
  "invoice.vendorMarkPaid": { vendorOnly: true },
  "invoice.close": { min: "assistant" },
  /** Print a quote for a detail before it happens: what each deputy's invoice would show (owner decision 2026-12-03). */
  "invoice.quote": { min: "assistant" },
  "billing.overrideLock": { min: "assistant" },
  "paymentIssue.report": { min: "personnel" },
  "paymentIssue.manage": { min: "assistant" },
  "w9.read": { min: "personnel", ownerScoped: true },
  "w9.uploadOwn": { min: "personnel", ownerScoped: true },
  /** Staff upload a W-9 for a person, and approve or reject W-9s. */
  "w9.uploadFor": { min: "assistant" },
  "w9.review": { min: "assistant" },
  /** Approve or correct an address a deputy or vendor kept as entered (owner decision 2026-11-29). */
  "address.review": { min: "assistant" },
  "user.manage": { min: "assistant" },
  "user.suspend": { min: "assistant" },
  "rank.manage": { min: "coordinator" },
  /** Add, rename and turn off special flags. */
  "qualification.manage": { min: "coordinator" },
  /** Grant or revoke a person's flag, and decide flag requests. */
  "qualification.grant": { min: "assistant" },
  /** Shift teams and times, and which one each deputy is on (owner decision 2026-12-02). */
  "shiftTeams.manage": { min: "coordinator" },
  /** Approve or deny a deputy's sign-up request (shift, rest or missing flag). */
  "signupRequest.decide": { min: "assistant" },
  "shiftRequest.decide": { min: "assistant" },
  "hireDate.decide": { min: "assistant" },
  "qualification.request": { min: "personnel" },
  "vendor.manage": { min: "assistant" },
  "vendor.read": { min: "assistant", vendorScoped: true, managerScoped: true },
  "vendor.paymentHold": { min: "assistant" },
  "vendorLocation.manageOwn": { min: "assistant", vendorScoped: true, managerScoped: true },
  "vendorContact.manage": { min: "assistant", vendorScoped: true, managerScoped: true },
  "vendorRequest.submit": { min: "assistant", vendorScoped: true },
  "vendorRequest.decide": { min: "assistant", managerScoped: true },
  "vendorJob.view": { min: "assistant", vendorScoped: true },
  "vendorJob.edit": { min: "assistant", vendorScoped: true },
  "vendorJob.cancel": { min: "assistant", vendorScoped: true },
  "vendorRestriction.manage": { min: "assistant" },
  "lateCancel.waive": { min: "assistant" },
  "audit.read": { min: "coordinator" },
  "settings.read": { min: "coordinator" },
  "settings.update.rules": { min: "coordinator" },
  /** Note presets: the ready-made notes staff pick from. */
  "notePreset.manage": { min: "assistant" },
  "settings.update.system": { min: "admin" },
  /** The agency's Email and Push switches per notification type and recipient group. */
  "settings.notifications": { min: "coordinator" },
  "season.manage": { min: "coordinator" },
  "report.run": { min: "assistant" },
  "earnings.read": { min: "personnel", ownerScoped: true },
  "planning.manageOwn": { min: "personnel", ownerScoped: true },
  "profile.updateOwn": { min: "personnel", ownerScoped: true },
  "message.send": { min: "personnel" },
  "message.sendAll": { min: "personnel" },
  /** Asking recipients to acknowledge a message, tracking it and reminding them (owner decision 2026-11-27). */
  "message.requireAck": { min: "assistant" },
  "opsPlan.submit": { min: "personnel" },
  /** Coordinators and admins upload, add as agreed and review any ops plan (owner decision 2026-12-02). */
  "opsPlan.manage": { min: "coordinator" },
  /** The ops plans page: plans overdue or waiting for review, and the library. */
  "opsPlan.read": { min: "assistant" },
  /** List stored files and delete those no longer needed (owner decision 2026-12-06). */
  "files.manage": { min: "coordinator" },
  "deputyNote.submit": { min: "personnel" },
  "deputyNote.manage": { min: "assistant" },
  "apiKey.manage": { min: "admin" },
  /** Addresses blocked after failed sign-ins: seeing them and lifting one early (owner decision 2026-12-04). */
  "ipBlock.manage": { min: "admin" },
  /** The data API and full export: every record, so admins (and admin-made API keys) only. */
  "data.readAll": { min: "admin" },
  "training.switch": { min: "assistant" },
  "training.reset": { min: "coordinator" },
  /** The outbox (training mode and staging) holds every unsent email, so staff only. */
  "training.outbox": { min: "coordinator" },
  /** On staging the outbox also holds everyone's sign-in codes, reset links and invites, so admins only. */
  "staging.outbox": { min: "admin" },
  /** Accessibility problem reports: they can name the reporter, so admins only. */
  "accessibilityReport.manage": { min: "admin" },
} as const satisfies Record<string, Rule>;

export type Action = keyof typeof RULES;
export const ACTIONS = Object.keys(RULES) as readonly Action[];

export type PolicyContext = { ownerUserId?: string; vendorId?: string };

const LEVEL: Record<Role, number> = { vendor: 0, personnel: 1, assistant_coordinator: 2, coordinator: 3, admin: 4 };
const MIN: Record<Level, number> = { personnel: 1, assistant: 2, coordinator: 3, admin: 4 };

function vendorMatches(actor: Actor, ctx?: PolicyContext): boolean {
  return actor.vendorId !== null && ctx?.vendorId !== undefined && ctx.vendorId === actor.vendorId;
}

/** True when the actor is a deputy who manages this vendor. Coordinators and admins manage every vendor already. */
export function managesVendor(actor: Actor, vendorId: string | null | undefined): boolean {
  return actor.role === "personnel" && !!vendorId && (actor.managedVendorIds ?? []).includes(vendorId);
}

/**
 * True when the actor manages this detail's vendor and may act on the detail as staff. Never for a confidential
 * detail: a vendor manager sees one only when assigned, and then as a deputy (owner decision 2026-11-27).
 */
export function managesJob(actor: Actor, job: { vendorId: string; confidential: boolean } | null | undefined): boolean {
  return !!job && !job.confidential && managesVendor(actor, job.vendorId);
}

/** A deputy who manages at least one vendor. */
export function isVendorManager(actor: Actor): boolean {
  return actor.role === "personnel" && (actor.managedVendorIds?.length ?? 0) > 0;
}

export function can(actor: Actor, action: Action, ctx?: PolicyContext): boolean {
  const rule: Rule = RULES[action];
  if ("vendorOnly" in rule) return actor.role === "vendor" && vendorMatches(actor, ctx);
  if (actor.role === "vendor") return "vendorScoped" in rule && rule.vendorScoped === true && vendorMatches(actor, ctx);
  if ("managerScoped" in rule && managesVendor(actor, ctx?.vendorId)) return true;
  if (LEVEL[actor.role] < MIN[rule.min]) return false;
  if ("ownerScoped" in rule && actor.role === "personnel") {
    return ctx?.ownerUserId !== undefined && ctx.ownerUserId === actor.userId;
  }
  return true;
}

export function assertCan(actor: Actor, action: Action, ctx?: PolicyContext): void {
  if (!can(actor, action, ctx)) throw new ForbiddenError();
}
