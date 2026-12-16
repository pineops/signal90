import Link from "next/link";
import { Notice } from "@/ui/components/Notice";

/** Who a vendor's batch is emailed to, or a warning with a way to fix it when no billing email is on file. */
export function BatchRecipients({ vendorId, vendorName, emails }: Readonly<{ vendorId: string; vendorName: string; emails: string[] }>) {
  if (emails.length) return <p className="m-0 text-sm text-muted">Emailed to: {emails.join(", ")}</p>;
  return (
    <Notice tone="warning" as="div">
      <span>
        No billing email on file. Add one on the vendor&apos;s page.{" "}
        <Link href={`/coordinate/vendors/${vendorId}`}>
          Open {vendorName}
        </Link>
      </span>
    </Notice>
  );
}
