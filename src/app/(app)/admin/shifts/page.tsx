import type { Metadata } from "next";
import Link from "next/link";
import { count } from "drizzle-orm";
import { users } from "@/db/schema";
import { withTx } from "@/ui/shell/request";
import { getSettings } from "@/domain/settings/settings";
import { listShiftSetup } from "@/domain/shifts/manage";
import { Card } from "@/ui/components/Card";
import { PageTitle } from "../../_personnel/TabLinks";
import { PATTERNS } from "../../profile/patterns";
import { agencySettingsActor } from "../_admin/session";
import { AddTeam, AddTime, TeamRowActions, TimeRowActions } from "./ShiftActions";

export const metadata: Metadata = { title: "Shift teams" };

const patternLabel = (cycle: string) => PATTERNS.find((p) => p.value === cycle)?.label ?? `Custom (${cycle})`;
const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);
const BUILT_IN = "Built in. For people with no fixed days or hours.";

/** The agency's shift teams and shift times; a deputy is put on one of each from Users. */
export default async function ShiftTeamsPage() {
  const actor = await agencySettingsActor();
  const { teams, times, rest, onTeam, onTime } = await withTx(async (tx) => {
    const setup = await listShiftSetup(actor, tx);
    const byTeam = await tx.select({ id: users.shiftTeamId, n: count() }).from(users).groupBy(users.shiftTeamId);
    const byTime = await tx.select({ id: users.shiftTimeId, n: count() }).from(users).groupBy(users.shiftTimeId);
    return {
      teams: setup.teams,
      times: setup.times,
      rest: (await getSettings(tx)).shiftRestHours,
      onTeam: new Map(byTeam.map((r) => [r.id, r.n])),
      onTime: new Map(byTime.map((r) => [r.id, r.n])),
    };
  });
  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle sub="Put each deputy on a team and a shift time from Users. Sign-up is refused during their shift, and a deputy can ask for approval.">Shift teams</PageTitle>
      <p className="m-0 text-sm text-muted">
        {rest ? `Rest before a shift: ${rest} hours. ` : "No rest rule before a shift. "}
        <Link href="/admin/settings/signup" className="underline">
          Change it in Sign-up settings
        </Link>
      </p>
      <section aria-labelledby="teams-title" className="flex flex-col gap-4.5">
        <h2 id="teams-title" className="m-0 text-title font-semibold">Teams</h2>
        <AddTeam />
        {teams.length ? (
          <Card pad={false} as="div">
            <ul className="m-0 list-none divide-y divide-divider p-0">
              {teams.map((t) => (
                <li key={`${t.id}-${t.updatedAt.getTime()}`} className="flex flex-col gap-2.5 px-4 py-3.25 md:flex-row md:items-start md:justify-between md:gap-4">
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="m-0 font-semibold">{t.name}</p>
                    {t.cycle && t.anchorDate ? (
                      <p className="m-0 text-sm text-muted">
                        {patternLabel(t.cycle)}, first work day {t.anchorDate}
                      </p>
                    ) : (
                      <>
                        <p className="m-0 text-sm">{BUILT_IN}</p>
                        <p className="m-0 text-sm text-muted">Pattern: None</p>
                      </>
                    )}
                    <p className="m-0 text-sm text-muted">{people(onTeam.get(t.id) ?? 0)}</p>
                  </div>
                  {t.cycle && t.anchorDate ? <TeamRowActions id={t.id} team={{ name: t.name, cycle: t.cycle, anchorDate: t.anchorDate }} /> : null}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <p className="m-0 text-sm text-muted">No teams yet.</p>
        )}
      </section>
      <section aria-labelledby="times-title" className="flex flex-col gap-4.5">
        <h2 id="times-title" className="m-0 text-title font-semibold">Shift times</h2>
        <AddTime />
        {times.length ? (
          <Card pad={false} as="div">
            <ul className="m-0 list-none divide-y divide-divider p-0">
              {times.map((t) => (
                <li key={`${t.id}-${t.updatedAt.getTime()}`} className="flex flex-col gap-2.5 px-4 py-3.25 md:flex-row md:items-start md:justify-between md:gap-4">
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="m-0 font-semibold">{t.label}</p>
                    {t.startTime && t.endTime ? null : (
                      <>
                        <p className="m-0 text-sm">{BUILT_IN}</p>
                        <p className="m-0 text-sm text-muted">Hours: None</p>
                      </>
                    )}
                    <p className="m-0 text-sm text-muted">{people(onTime.get(t.id) ?? 0)}</p>
                  </div>
                  {t.startTime && t.endTime ? <TimeRowActions id={t.id} time={{ label: t.label, startTime: t.startTime, endTime: t.endTime }} /> : null}
                </li>
              ))}
            </ul>
          </Card>
        ) : (
          <p className="m-0 text-sm text-muted">No shift times yet.</p>
        )}
      </section>
    </div>
  );
}
