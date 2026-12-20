import type { W9Row } from "@/domain/w9/w9";
import { dayText } from "@/domain/w9/w9";
import { Chip, type ChipTone } from "@/ui/components/Chip";
import { dateLabel } from "../_personnel/format";

const STATUS: Record<W9Row["status"], { label: string; tone: ChipTone }> = {
  approved: { label: "Approved", tone: "success" },
  pending: { label: "Pending review", tone: "warning" },
  rejected: { label: "Not approved", tone: "danger" },
};
/** A W-9 recorded as received is approved at once, or removed (rejected) when recorded by mistake. */
const RECEIVED: Record<W9Row["status"], { label: string; tone: ChipTone }> = { ...STATUS, approved: { label: "On file", tone: "success" }, rejected: { label: "Removed", tone: "danger" } };

/** " by Casey Oakes" when staff uploaded it for the person, else nothing. */
export const uploadedBy = (name: string | null) => (name ? ` by ${name}` : "");

/** The review status of one W-9 as a chip. */
export function W9StatusChip({ status, source = "uploaded" }: Readonly<{ status: W9Row["status"]; source?: W9Row["source"] }>) {
  const s = (source === "received" ? RECEIVED : STATUS)[status];
  return <Chip tone={s.tone}>{s.label}</Chip>;
}

/** "Signed Jan 15, 2026", or "Signature date unknown" for a W-9 approved when review began. */
export function signedText(w9: Pick<W9Row, "signedOn" | "grandfathered">): string {
  if (!w9.signedOn) return w9.grandfathered ? "On file before W-9 review began. Signature date unknown" : "Signature date unknown";
  return `Signed ${dayText(w9.signedOn)}`;
}

/** "Uploaded Mar 2, 2026 by Casey Oakes", or for a W-9 sent outside Signal 90, "Recorded as received by Casey Oakes on Mar 2, 2026". */
export function w9OriginText(w9: Pick<W9Row, "source" | "uploadedAt">, byName: string | null): string {
  if (w9.source === "received") return `Recorded as received${uploadedBy(byName)} on ${dateLabel(w9.uploadedAt)}`;
  return `Uploaded ${dateLabel(w9.uploadedAt)}${uploadedBy(byName)}`;
}

/** Whether the W-9 has a stored file to view or download: not one recorded as received, nor one whose file was deleted. */
export const w9HasFile = (w9: Pick<W9Row, "fileId"> & { fileDeleted: boolean }) => w9.fileId !== null && !w9.fileDeleted;
