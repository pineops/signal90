import type { Metadata } from "next";
import { withTx } from "@/ui/shell/request";
import { agencyLogoInfo } from "@/domain/settings/logo";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { initialsOf } from "@/domain/users/profile";
import { Card, CardTitle } from "@/ui/components/Card";
import { PageTitle } from "../../_personnel/TabLinks";
import { saveSettingsAction } from "../_admin/actions";
import { SettingsForm } from "../_admin/forms";
import { agencySettingsActor } from "../_admin/session";
import { GROUPS, groupValues } from "../_admin/settings-groups";
import { LogoUpload } from "./LogoUpload";
import { saveTimeZoneAction } from "../system/_system/actions";
import { timeZoneName, timeZoneOptions } from "@/domain/time/zones";
import { Notice } from "@/ui/components/Notice";

export const metadata: Metadata = { title: "Agency profile" };

/** The agency time zone: admins change it; coordinators see it. */
function TimeZoneCard({ settings, admin }: Readonly<{ settings: AgencySettings; admin: boolean }>) {
  const zone = settings.agencyTimeZone;
  const group = GROUPS["time-zone"];
  const fields = group.fields.map((f) => ({ ...f, options: timeZoneOptions(zone) }));
  return (
    <Card className="max-w-240">
      <CardTitle>{group.title}</CardTitle>
      <p className="m-0 text-sm text-muted">Release times, hour-cap days and weeks, dates without a time, reminders, and every date shown, printed or exported use it.</p>
      {admin ? (
        <>
          <Notice tone="warning">
            Changing it moves when release times, hour-cap days and date-only values fall. Details that have not opened yet get new release dates. Existing details keep their saved start and end times, so they show at a different clock time.
          </Notice>
          <SettingsForm slug={group.slug} fields={fields} initial={groupValues(group, settings)} save={saveTimeZoneAction} saveLabel={group.save} />
        </>
      ) : (
        <>
          <p className="m-0">
            {timeZoneName(zone)} ({zone})
          </p>
          <p className="m-0 text-sm text-muted">Only admins can change the time zone.</p>
        </>
      )}
    </Card>
  );
}

/** The agency's name, Sheriff, contact lines and logo, as invoices print them. */
export default async function AgencyPage() {
  const actor = await agencySettingsActor();
  const { settings, logo } = await withTx(async (tx) => ({ settings: await getSettings(tx), logo: await agencyLogoInfo(tx).catch(() => null) }));
  const group = GROUPS.agency;
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="Printed at the top of every invoice and shown at sign-in.">Agency profile</PageTitle>
      <div className="grid items-start gap-4.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <CardTitle>Details</CardTitle>
          <SettingsForm slug={group.slug} fields={group.fields} initial={groupValues(group, settings)} save={saveSettingsAction} saveLabel={group.save} />
        </Card>
        <Card>
          <CardTitle>Logo</CardTitle>
          <LogoUpload key={logo?.fileId ?? "none"} logo={logo} initials={initialsOf(settings.agency.name)} />
        </Card>
      </div>
      <TimeZoneCard settings={settings} admin={actor.role === "admin"} />
    </div>
  );
}
