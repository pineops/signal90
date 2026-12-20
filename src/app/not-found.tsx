import type { Metadata } from "next";
import { ButtonLink } from "@/ui/components/Button";
import { AuthShell } from "@/ui/shell/AuthShell";
import { loadLogo, loadSettings } from "./(auth)/settings";

export const metadata: Metadata = { title: "Page not found" };

/** Any address with no page, signed in or out: says so plainly, with one way home. */
export default async function NotFound() {
  const { agency } = await loadSettings();
  const logo = await loadLogo();
  return (
    <AuthShell agencyName={agency.name} logo={logo} title="Page not found">
      <p className="m-0 text-muted">That page doesn&apos;t exist or has moved.</p>
      <ButtonLink href="/" full>
        Go to Home
      </ButtonLink>
    </AuthShell>
  );
}
