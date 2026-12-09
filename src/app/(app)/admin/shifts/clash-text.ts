import type { ShiftClash } from "@/domain/shifts/clashes";
import { failedCallMessage } from "@/lib/action-error";
import { dayLabel, timeRange } from "../../_personnel/format";

const PLACE: Record<ShiftClash["status"], string> = { signed_up: "Signed up", pending_short: "Shorter shift pending", backup: "On backup" };
const WHY: Record<ShiftClash["reason"], string> = { shift: "during the new shift", rest: "too close before a shift for the rest rule" };

/**
 * "#1042 Stadium security, Mon, Mar 5, 5:00 to 11:00 PM. Signed up, during the new shift." The times may be ISO
 * strings: the bulk review's plan comes to the browser as JSON.
 */
export function clashText(c: ShiftClash): string {
  const start = new Date(c.startAt);
  const end = new Date(c.endAt);
  return `#${c.number} ${c.title}, ${dayLabel(start)}, ${timeRange(start, end)}. ${PLACE[c.status]}, ${WHY[c.reason]}.`;
}

/** Runs the clash lookup before a save; a call that throws comes back as the message to show instead. */
export async function checkClashes(lookup: () => Promise<ShiftClash[]>): Promise<{ clashes: ShiftClash[] } | { error: string }> {
  try {
    return { clashes: await lookup() };
  } catch (e) {
    return { error: failedCallMessage(e) };
  }
}
