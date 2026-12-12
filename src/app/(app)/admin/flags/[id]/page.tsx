import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { STAFF_PAGE, recordTitle } from "@/ui/shell/record-title";
import { flagRecord, type FlagRecord } from "@/domain/admin/views";
import type { Actor } from "@/domain/actor";
import { NotFoundError } from "@/domain/errors";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { PageTitle } from "../../../_personnel/TabLinks";
import { dateLabel } from "../../../_personnel/format";
import { CountSection, OwnRequestNote } from "../../../coordinate/_coordinator/ui";
import { managementActor } from "../../_admin/session";
import { GrantFlag, RevokeFlag } from "../../users/UserActions";


type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return recordTitle("Special flag", STAFF_PAGE, async (actor, tx) => (await flagRecord(actor, tx, id)).flag.name);
}

/** Revoke, or why not: the viewer's own flag (an assistant coordinator's, owner decision 10) or an account they cannot change. */
function HolderAction({ holder: h, flag, actor }: Readonly<{ holder: FlagRecord["holders"][number]; flag: FlagRecord["flag"]; actor: Actor }>) {
  if (h.canChange) return <RevokeFlag userId={h.userId} qualificationId={flag.id} label={`${flag.name} from ${h.name}`} />;
  if (h.userId === actor.userId) return <OwnRequestNote text="Another coordinator or assistant coordinator changes your flags." />;
  // A coordinator is refused only an admin's account; an assistant coordinator a coordinator's too.
  return <span className="text-sm text-muted">{actor.role === "assistant_coordinator" ? "Coordinator or admin account" : "Admin account"}</span>;
}

/** Who holds one flag; grant it to someone or revoke it. */
export default async function FlagPage({ params }: Readonly<Props>) {
  const actor = await managementActor();
  const { id } = await params;
  const rec = await withTx(async (tx) => {
    try {
      return await flagRecord(actor, tx, id);
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  });
  if (!rec) notFound();
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin/flags">Special flags</Link>
      </p>
      <PageTitle action={!rec.flag.active ? <Chip>Off</Chip> : undefined}>{rec.flag.name}</PageTitle>
      <CountSection title="People who hold it" count={rec.holders.length}>
        {rec.holders.length ? (
          <Card pad={false} as="div">
            <ul className="m-0 list-none divide-y divide-divider p-0">
              {rec.holders.map((h) => (
                <li key={h.userId} className="flex items-center justify-between gap-3 px-4 py-3.25">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <Link href={`/admin/users/${h.userId}`} className="font-semibold text-ink hover:text-link">
                      {h.name}
                    </Link>
                    <span className="text-sm text-muted">
                      {h.rankName ? `${h.rankName}. ` : ""}Since {dateLabel(h.grantedAt)}
                    </span>
                  </span>
                  <HolderAction holder={h} flag={rec.flag} actor={actor} />
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <Card pad={false}>
            <EmptyState title="Nobody holds it yet">Grant it below, or approve a request on Special flags.</EmptyState>
          </Card>
        )}
      </CountSection>
      {rec.flag.active ? (
        <Card>
          <CardTitle>Grant this flag</CardTitle>
          <GrantFlag qualificationId={rec.flag.id} chooseLabel="Person" choices={rec.candidates} />
        </Card>
      ) : null}
    </div>
  );
}
