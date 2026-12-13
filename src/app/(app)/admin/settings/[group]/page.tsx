import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { reviewerOptions } from "@/domain/admin/views";
import { listPositionTypes } from "@/domain/jobs/job-types";
import { getSettings } from "@/domain/settings/settings";
import { Card, CardTitle } from "@/ui/components/Card";
import { PageTitle } from "../../../_personnel/TabLinks";
import { saveSettingsAction } from "../../_admin/actions";
import { SettingsForm } from "../../_admin/forms";
import { agencySettingsActor } from "../../_admin/session";
import { GROUPS, PAGE_GROUPS, groupValues } from "../../_admin/settings-groups";
import { ROLE_LABEL } from "../../_admin/labels";
import { EmailMessages } from "../../_admin/EmailMessages";
import { HoldByDate } from "../../_admin/HoldByDate";
import { listMessages } from "@/domain/email-messages/store";
import { resolveMapProvider } from "@/domain/settings/map-provider";
import { googleKeyProblem } from "@/domain/vendors/geocode";
import { Notice } from "@/ui/components/Notice";
import { saveMapTilesAction } from "../../system/_system/actions";
import { MapProviderForm } from "./MapProviderForm";

type Props = { params: Promise<{ group: string }> };

/**
 * OpenStreetMap or Google (owner decision 2026-11-28). Admins choose it and enter the keys; coordinators see which is
 * in use. Both see why Google fell back to OpenStreetMap, when it did.
 */
function MapProviderCard({ settings, admin }: Readonly<{ settings: Awaited<ReturnType<typeof getSettings>>; admin: boolean }>) {
  const m = settings.mapProvider;
  const resolved = resolveMapProvider(settings);
  const refused = m.provider === "google" && resolved.provider === "google" ? googleKeyProblem() : null;
  const warning = resolved.warning ?? refused?.message ?? null;
  return (
    <Card className="max-w-240">
      {warning ? <Notice tone="warning">{warning}</Notice> : null}
      {admin ? (
        <MapProviderForm initial={m.provider} browserKeySet={!!m.browserKeyEnc} serverKeySet={!!m.serverKeyEnc} />
      ) : (
        <>
          <h2 className="m-0 text-title font-semibold md:text-base">Map provider</h2>
          <p className="m-0">{m.provider === "google" ? "Google, for maps and address checks." : "OpenStreetMap, for maps and address checks."}</p>
          <p className="m-0 text-sm text-muted">Only admins can change the map provider and its keys.</p>
        </>
      )}
    </Card>
  );
}

/** The tile address and attribution: admins change them; coordinators see them. */
function MapTilesCard({ settings, admin }: Readonly<{ settings: Awaited<ReturnType<typeof getSettings>>; admin: boolean }>) {
  const group = GROUPS["map-tiles"];
  return (
    <Card className="max-w-240">
      <CardTitle>{group.title}</CardTitle>
      {admin ? (
        <SettingsForm slug={group.slug} fields={group.fields} initial={groupValues(group, settings)} save={saveMapTilesAction} saveLabel={group.save} />
      ) : (
        <>
          <p className="m-0 break-all">Tile address: {settings.mapTileUrl}</p>
          <p className="m-0">Attribution: {settings.mapAttribution}</p>
          <p className="m-0 text-sm text-muted">Only admins can change the map tiles.</p>
        </>
      )}
    </Card>
  );
}

const groupOf = (slug: string) => ((PAGE_GROUPS as readonly string[]).includes(slug) ? GROUPS[slug as (typeof PAGE_GROUPS)[number]] : null);

/** Tab titles that differ from the heading, where the heading alone would repeat another page's title (the map is "Map"). */
const TAB_TITLE: Partial<Record<string, string>> = { map: "Map settings" };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const slug = (await params).group;
  return { title: TAB_TITLE[slug] ?? groupOf(slug)?.title ?? "Settings" };
}

/** One group of agency rules on one page with one Save. */
export default async function SettingsGroupPage({ params }: Readonly<Props>) {
  const actor = await agencySettingsActor();
  const group = groupOf((await params).group);
  if (!group) notFound();
  const { settings, positions, reviewers, messages } = await withTx(async (tx) => ({
    settings: await getSettings(tx),
    // Reminders and locks also holds the agency's email messages (owner decision 2026-11-27).
    messages: group.slug === "reminders" ? await listMessages(actor, tx) : null,
    positions: group.fields.some((f) => f.kind === "positionType") ? (await listPositionTypes(actor, tx)).filter((p) => p.active) : [],
    reviewers: group.fields.some((f) => f.kind === "reviewers") ? await reviewerOptions(actor, tx) : [],
  }));
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin">Management</Link>
      </p>
      <PageTitle sub={group.intro}>{group.title}</PageTitle>
      {group.slug === "map" ? <MapProviderCard settings={settings} admin={actor.role === "admin"} /> : null}
      {/* Hold or release by date sits above the Sign-up rules (owner, 2026-12-12); it acts at once, apart from Save. */}
      {group.slug === "signup" ? <HoldByDate /> : null}
      <Card className="max-w-240">
        <SettingsForm
          slug={group.slug}
          fields={group.fields}
          initial={groupValues(group, settings)}
          save={saveSettingsAction}
          saveLabel={group.save}
          options={{
            positionType: positions.map((p) => ({ id: p.id, name: p.name })),
            reviewers: reviewers.map((r) => ({ id: r.id, name: `${r.name} (${ROLE_LABEL[r.role]})` })),
          }}
        />
      </Card>
      {group.slug === "map" ? <MapTilesCard settings={settings} admin={actor.role === "admin"} /> : null}
      {messages ? <EmailMessages groups={messages} admin={actor.role === "admin"} /> : null}
    </div>
  );
}
