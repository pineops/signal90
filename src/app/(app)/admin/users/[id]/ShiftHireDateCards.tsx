import Link from "next/link";
import { Card, CardTitle } from "@/ui/components/Card";
import { hireDateText } from "@/domain/users/hire-date";
import { dayText } from "@/domain/w9/w9";
import { ShiftPicker } from "../../shifts/ShiftPicker";
import { EditHireDate } from "../UserActions";

/** What the cards read from the user record. */
type Rec = { canChange: boolean; user: { id: string; active: boolean; hireDate: string | null; shiftTeamId: string | null; shiftTimeId: string | null } };

type ShiftSetup = {
  teams: Array<{ id: string; name: string }>;
  times: Array<{ id: string; name: string }>;
  current: string;
  /** The person's open shift request, answered on To-do. */
  request: { teamName: string; timeLabel: string; wantedOn: string; note: string | null } | null;
};

/** "Requested: Bravo 6 PM to 6 AM, starting Jan 4, 2027. Note: ..." with a link to answer it on To-do (not on one's own). */
function OpenShiftRequest({ request, own }: Readonly<{ request: ShiftSetup["request"]; own: boolean }>) {
  if (!request) return null;
  return (
    <p className="m-0 text-sm">
      Requested: {request.teamName} {request.timeLabel}, starting {dayText(request.wantedOn)}.{request.note ? ` Note: ${request.note}` : ""}
      {own ? null : (
        <>
          {" "}
          <Link href="/coordinate#shift-requests">Answer it on To-do</Link>
        </>
      )}
    </p>
  );
}

/**
 * The agency shift the person is on (the sign-up checks use it), with Team and Shift time for those who may change it.
 * `own`: an assistant coordinator on their own page, whose shift goes through approval (owner decision 10).
 * `setsShifts`: the viewer may set a shift here (coordinators and admins); an assistant coordinator answers shift
 * requests on To-do instead.
 */
export function ShiftCard({ rec, shift, own, setsShifts }: Readonly<{ rec: Rec; shift: ShiftSetup; own: boolean; setsShifts: boolean }>) {
  const u = rec.user;
  const lists = shift.teams.length > 0 && shift.times.length > 0;
  let change: React.ReactNode = null;
  if (own) {
    change = (
      <p className="m-0 text-sm text-muted">
        Your shift goes through approval. Ask for it on <Link href="/profile#shift">Profile</Link>.
      </p>
    );
  } else if (setsShifts && rec.canChange && u.active && lists) {
    change = <ShiftPicker key={`${u.shiftTeamId}-${u.shiftTimeId}`} userId={u.id} teams={shift.teams} times={shift.times} teamId={u.shiftTeamId} timeId={u.shiftTimeId} />;
  } else if (setsShifts && rec.canChange && u.active) {
    change = (
      <p className="m-0 text-sm text-muted">
        Add teams and shift times in <Link href="/admin/shifts">Shift teams</Link> first.
      </p>
    );
  }
  return (
    <Card id="shift" className="scroll-mt-24">
      <CardTitle>Shift</CardTitle>
      <p className="m-0">{shift.current === "No shift" ? "Not on a shift." : shift.current}</p>
      <OpenShiftRequest request={shift.request} own={own} />
      {change}
    </Card>
  );
}

/**
 * Date of hire and years of service (the earlier sign-up by years of service uses it). A deputy enters it once for
 * approval; afterward only staff change it, here. `own`: an assistant coordinator on their own page sends theirs for
 * approval on Profile (owner decision 10).
 */
export function HireDateCard({ rec, request, today, now, own }: Readonly<{ rec: Rec; request: { hireDate: string } | null; today: string; now: Date; own: boolean }>) {
  const u = rec.user;
  return (
    <Card id="hire-date" className="scroll-mt-24">
      <CardTitle>Date of hire</CardTitle>
      <p className="m-0">{u.hireDate ? hireDateText(u.hireDate, now) : "No date of hire set. Counts as 0 years of service."}</p>
      {request ? (
        <p className="m-0 text-sm">
          Entered by them for approval: {dayText(request.hireDate)}.
          {own ? null : (
            <>
              {" "}
              <Link href="/coordinate#hire-date-requests">Answer it on To-do</Link>
            </>
          )}
        </p>
      ) : null}
      {own && !u.hireDate ? (
        <p className="m-0 text-sm text-muted">
          Your date of hire goes through approval. Send it on <Link href="/profile#hire-date">Profile</Link>.
        </p>
      ) : null}
      {rec.canChange && !own ? <EditHireDate key={u.hireDate ?? ""} userId={u.id} hireDate={u.hireDate} today={today} /> : null}
    </Card>
  );
}
