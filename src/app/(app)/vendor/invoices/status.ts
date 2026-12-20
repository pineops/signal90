import type { ChipTone } from "@/ui/components/Chip";

const STATUS: Record<string, { text: string; tone: ChipTone }> = {
  sent: { text: "To pay", tone: "attention" },
  paid: { text: "Paid", tone: "success" },
  written_off: { text: "Closed", tone: "neutral" },
  returned: { text: "Withdrawn", tone: "neutral" },
};

/** An invoice's state for the vendor, as the Invoices list and the invoice page show it. */
export function vendorInvoiceChip(i: { status: string; vendorPaid: unknown }): { text: string; tone: ChipTone } {
  if (i.status === "sent" && i.vendorPaid) return { text: "You marked paid", tone: "info" };
  return STATUS[i.status] ?? { text: "Sent", tone: "neutral" };
}
