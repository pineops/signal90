import { Card } from "@/ui/components/Card";
import { ButtonLink } from "@/ui/components/Button";
import { loadShell } from "@/ui/shell/load-shell";
import { PageTitle } from "../_personnel/TabLinks";

/**
 * The page served with HTTP 403: to an assistant coordinator on an agency-wide page, and to a coordinator on a System
 * screen.
 */
export default async function Forbidden() {
  const assistant = (await loadShell())?.actor.role === "assistant_coordinator";
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle>{assistant ? "Coordinators and admins only" : "Admins only"}</PageTitle>
      <Card>
        <p className="m-0 max-w-[70ch]">
          {assistant
            ? "Assistant coordinators cannot open this page. Ask a coordinator or admin if something here needs to change."
            : "Email server and security settings can be changed only by an admin. Ask an admin if something here needs to change."}
        </p>
        <ButtonLink href="/admin" variant="secondary" className="w-fit">
          Back to Management
        </ButtonLink>
      </Card>
    </div>
  );
}
