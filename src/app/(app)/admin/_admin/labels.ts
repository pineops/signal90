import type { Role } from "@/domain/actor";
import type { NotePresetContext } from "@/domain/jobs/job-types";
import type { StaffRole } from "@/domain/users/bulk";

export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", coordinator: "Coordinator", assistant_coordinator: "Assistant coordinator", personnel: "Personnel", vendor: "Vendor" };

/**
 * The roles a role picker offers to someone of `role`: coordinators and admins give Assistant coordinator, only admins
 * give Admin, and assistant coordinators give none, so they see no role picker (owner decision).
 */
export function roleChoices(role: Role): StaffRole[] {
  switch (role) {
    case "admin":
      return ["personnel", "assistant_coordinator", "coordinator", "admin"];
    case "coordinator":
      return ["personnel", "assistant_coordinator", "coordinator"];
    default:
      return [];
  }
}

/** Where each note preset is offered. */
export const PRESET_CONTEXT_LABEL: Record<NotePresetContext, string> = {
  vendor_paid: "Vendor marks an invoice paid",
  deputy_paid: "Deputy confirms payment",
  report_nonpayment: "Deputy reports nonpayment",
  issue_note: "Note on a payment issue",
  waiting_on: "Waiting on someone",
  send_back: "Coordinator sends an invoice back",
};

export const DECISION_LABEL = { keep: "Keep", change: "Changed", deactivate: "Turn off" } as const;

/** "Changed" only when the item recorded access changes; a change decided with a note alone is "Needs change". */
export function decisionLabel(i: { decision: keyof typeof DECISION_LABEL | null; changes: unknown }): string {
  if (!i.decision) return "Not decided";
  if (i.decision === "change" && !i.changes) return "Needs change";
  return DECISION_LABEL[i.decision];
}
