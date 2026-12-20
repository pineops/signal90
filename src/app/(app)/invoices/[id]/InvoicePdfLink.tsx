import Link from "next/link";
import { invoicePdfPath, invoicePdfViewPath } from "@/domain/links";
import { Icon } from "@/ui/icons";

/**
 * View (the PDF drawn in the page) and Download for one invoice. The PDF route and the view page apply the access
 * rule (staff: any state; others: their own).
 */
export function InvoicePdfLink({ number, compact = false }: Readonly<{ number: string; compact?: boolean }>) {
  const link = `inline-flex min-h-11 w-fit items-center gap-1.5 font-semibold whitespace-nowrap ${compact ? "text-xs" : "text-sm"}`;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3">
      <Link href={invoicePdfViewPath(number)} className={link}>
        <Icon name="file" size={16} />
        {compact ? "View" : "View PDF"}
        <span className="sr-only"> for invoice {number}</span>
      </Link>
      <a href={invoicePdfPath(number)} className={link} download>
        <Icon name="download" size={16} />
        {compact ? "PDF" : "Download PDF"}
        <span className="sr-only"> for invoice {number}</span>
      </a>
    </span>
  );
}
