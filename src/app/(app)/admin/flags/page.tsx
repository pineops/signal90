import type { Metadata } from "next";
import { withTx } from "@/ui/shell/request";
import { flagOverview, type FlagRequestRow } from "@/domain/admin/views";
import { Card } from "@/ui/components/Card";
import { EmptyState } from "@/ui/components/EmptyState";
import { PageTitle } from "../../_personnel/TabLinks";
import { dateLabel, plural } from "../../_personnel/format";
import { CountSection, OwnRequestNote, Row, Rows } from "../../coordinate/_coordinator/ui";
import { isAgencyStaff } from "@/domain/auth/roles";
import type { Actor } from "@/domain/actor";
import { managementActor } from "../_admin/session";
import { AddFlag, FlagList, FlagRequestActions } from "../_admin/lists";

export const metadata: Metadata = { title: "Special flags" };

/**
 * Approve and Deny, or who decides the request instead: someone else for the viewer's own, an admin for an admin's,
 * and for an assistant coordinator a coordinator or admin for a coordinator's.
 */
function flagActions(r: FlagRequestRow, viewer: Actor) {
  if (r.canDecide) return <FlagRequestActions id={r.id} who={r.userName} />;
  if (r.userId === viewer.userId) return <OwnRequestNote />;
  return <span className="text-sm text-muted">{viewer.role === "assistant_coordinator" ? "A coordinator or admin decides this one" : "An admin decides this one"}</span>;
}

/**
 * Requests waiting for a decision first, then every flag with how many people hold it. Adding, renaming and turning
 * off a flag stay with coordinators and admins (owner decision 3).
 */
export default async function FlagsPage() {
  const actor = await managementActor();
  const manage = isAgencyStaff(actor.role);
  const { flags, requests } = await withTx((tx) => flagOverview(actor, tx));
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="Qualifications such as K9 or Incident Commander. Positions can require them.">Special flags</PageTitle>
      <CountSection title="Requests" count={requests.length}>
        {requests.length ? (
          <Rows>
            {requests.map((r) => (
              <Row
                key={r.id}
                title={`${r.userName} asks for ${r.flagName}`}
                href={`/admin/users/${r.userId}`}
                meta={`Asked ${dateLabel(r.createdAt)}`}
                actions={flagActions(r, actor)}
              >
                {r.note ? <p className="m-0 text-body">{r.note}</p> : null}
              </Row>
            ))}
          </Rows>
        ) : (
          <Card pad={false}>
            <EmptyState title="No requests waiting">When someone asks for a flag on their profile, it shows up here.</EmptyState>
          </Card>
        )}
      </CountSection>
      <CountSection title="Flags" count={flags.filter((f) => f.active).length}>
        <FlagList manage={manage} items={flags.map((f) => ({ id: f.id, name: f.name, active: f.active, href: `/admin/flags/${f.id}`, meta: plural(f.holders, "person", "people") }))} />
      </CountSection>
      {manage ? (
        <CountSection title="Add a flag">
          <AddFlag />
        </CountSection>
      ) : null}
    </div>
  );
}
