import type { Metadata } from "next";
import { ButtonLink } from "@/ui/components/Button";

export const metadata: Metadata = { title: "Page not found" };

/**
 * A record or page that is not there, or not the person's to see, inside the signed-in frame: the frame keeps its one
 * main landmark, so this has none of its own. Addresses with no page at all get the signed-out not-found page.
 */
export default function AppNotFound() {
  return (
    <div className="flex flex-col items-start gap-4">
      <h1 className="m-0 text-2xl font-bold md:text-3xl">Page not found</h1>
      <p className="m-0 text-muted">That page doesn&apos;t exist or has moved.</p>
      <ButtonLink href="/">Go to Home</ButtonLink>
    </div>
  );
}
