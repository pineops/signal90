import type { RequestPersonStatus } from "@/domain/w9/requests";
import type { ChipTone } from "@/ui/components/Chip";

/** How each person's part of a W-9 request reads, and the order people are listed in (still to do first). */
export const REQUEST_STATUS: Record<RequestPersonStatus, { label: string; tone: ChipTone }> = {
  done: { label: "Done", tone: "success" },
  pending: { label: "Pending review", tone: "warning" },
  rejected: { label: "Rejected", tone: "danger" },
  missing: { label: "Missing", tone: "neutral" },
};
export const REQUEST_ORDER: RequestPersonStatus[] = ["missing", "rejected", "pending", "done"];
