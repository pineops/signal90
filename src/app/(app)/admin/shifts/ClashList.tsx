import Link from "next/link";
import type { ShiftClash } from "@/domain/shifts/clashes";
import { jobHref } from "@/domain/links";
import { clashText } from "./clash-text";

/** The sign-ups a shift change would block, each linked to its detail. Nothing when there are none. */
export function ClashList({ clashes, lead = "This shift would block these sign-ups. They stay as they are; handle each on its detail." }: Readonly<{ clashes: ShiftClash[]; lead?: string }>) {
  if (clashes.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 text-sm" data-testid="shift-clashes">
      <p className="m-0 font-semibold">{lead}</p>
      <ul className="m-0 flex flex-col gap-1 pl-5">
        {clashes.map((c) => (
          <li key={c.jobId}>
            <Link href={jobHref(c)}>{clashText(c)}</Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
