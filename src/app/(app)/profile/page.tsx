import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { withTx } from "@/ui/shell/request";
import { personShift, shiftOptions } from "@/domain/shifts/shifts";
import { ownOpenShiftRequest, type ShiftRequest } from "@/domain/shifts/shift-requests";
import { hireDateText, lastDeniedHireDateRequest, ownOpenHireDateRequest, type HireDateRequest } from "@/domain/users/hire-date";
import { hireDateOf } from "@/domain/release/seniority";
import { alertSettings } from "@/domain/personnel/views";
import { appUrl } from "@/domain/auth/invites";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { getCalendarFeedStatus } from "@/domain/planning/calendar";
import { calendarTokenStatus } from "@/domain/planning/ics-feed";
import { getEarningsGoal, listHiddenVendors } from "@/domain/planning/preferences";
import { dutyIntervals, getWorkSchedule, listScheduleExceptions } from "@/domain/planning/schedule";
import { agencyDateOnly, agencyDateParts, agencyDayKey, agencyInstant } from "@/domain/time/agency-time";
import { getOwnContact } from "@/domain/users/contact";
import { getSettings } from "@/domain/settings/settings";
import { approvedW9, dayText, w9History } from "@/domain/w9/w9";
import { openW9RequestsFor, readW9Lock } from "@/domain/w9/requests";
import { w9Mode, w9OutsideEmail } from "@/domain/w9/in-use";
import { ProfileW9 } from "./W9Card";
import { ActionLink } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Notice } from "@/ui/components/Notice";
import { MapsPreferenceControl } from "@/ui/components/MapsLink";
import { loadShell } from "@/ui/shell/load-shell";
import { SignOutButton } from "@/ui/shell/SignOutButton";
import { ThemeToggle } from "@/ui/theme";
import { dateLabel, dateTime, dayLabel, hhmmText, monthDay } from "../_personnel/format";
import { HideVendorButton } from "../_personnel/HideVendorButton";
import { FeedCard } from "./FeedCard";
import { myFlags, type MyFlag } from "@/domain/jobs/qualifications";
import type { Actor } from "@/domain/actor";
import type { Tx } from "@/db/client";
import { Chip } from "@/ui/components/Chip";
import {
  AlertPrefs,
  CalendarLinkForm,
  ContactForm,
  ExceptionForm,
  GoalForm,
  HireDateForm,
  QuietHoursForm,
  RequestFlag,
  RemoveException,
  ScheduleEditor,
  ShiftRequestForm,
  WithdrawHireDateRequest,
  WithdrawShiftRequest,
} from "./forms";
import { cookies } from "next/headers";
import { ownPushEndpoints } from "@/domain/notifications/prefs";
import { LAYOUT_COOKIE, parseLayout } from "@/ui/layout-mode";
import { LayoutSwitch } from "@/ui/shell/LayoutSwitch";
import { PushSwitch } from "@/ui/shell/PushSwitch";
import { SignedInOn } from "@/ui/shell/SignedInOn";
import { signOutOtherDevicesAction } from "@/ui/shell/device-actions";
import { loadOwnSessions } from "@/ui/shell/own-sessions";
import { subscribePushAction, unsubscribePushAction } from "../_personnel/actions";

export const metadata: Metadata = { title: "Profile" };

const DAY_MS = 86_400_000;

type Schedule = Awaited<ReturnType<typeof getWorkSchedule>>;
type ScheduleException = Awaited<ReturnType<typeof listScheduleExceptions>>[number];

/** A preview day: on duty, a day off, or neither. */
function dayClass(on: boolean, off: boolean): string {
  if (on) return "bg-accent font-semibold text-on-accent";
  return off ? "border-2 border-dashed border-warning-strong" : "bg-sunken text-muted";
}

/** "Day off on Tue, Dec 1" or "Extra shift 6 PM to 2 AM on Tue, Dec 1". */
function exceptionLabel(e: ScheduleException): string {
  const what = e.kind === "off" ? "Day off" : `Extra shift ${hhmmText(e.shiftStart ?? "")} to ${hhmmText(e.shiftEnd ?? "")}`;
  return `${what} on ${dayLabel(agencyDateOnly(e.date)!)}`;
}

/** The next four weeks of duty and leave, the upcoming days off and extra shifts, and the form to add one. */
function FourWeeks({
  days,
  dutyDays,
  leave,
  exceptions,
  today,
  weekStartsOn,
  weeksFrom,
  schedule,
}: Readonly<{
  days: Array<{ key: string; day: number }>;
  dutyDays: Set<string>;
  leave: Set<string>;
  exceptions: ScheduleException[];
  today: string;
  weekStartsOn: number;
  weeksFrom: Date;
  schedule: Schedule | undefined;
}>) {
  const leaveText = leave.size ? `, leave on ${[...leave].filter((k) => days.some((d) => d.key === k)).length} days` : "";
  return (
    <Card>
      <div className="flex items-baseline justify-between gap-2">
        <CardTitle>Next 4 weeks</CardTitle>
        <span className="text-sm text-muted">
          {monthDay(weeksFrom)} to {monthDay(new Date(weeksFrom.getTime() + 27 * DAY_MS))}
        </span>
      </div>
      <div
        role="img"
        aria-label={`Four week preview: ${days.filter((d) => dutyDays.has(d.key)).length} days on duty${leaveText}`}
        className="grid grid-cols-7 gap-1 text-center text-sm"
      >
        {Array.from({ length: 7 }, (_, i) => (weekStartsOn + i) % 7).map((day) => (
          <span key={day} aria-hidden className="text-xs font-semibold text-muted">
            {"SMTWTFS"[day]}
          </span>
        ))}
        {days.map((d) => {
          const on = dutyDays.has(d.key);
          const off = leave.has(d.key);
          return (
            <span
              key={d.key}
              aria-hidden
              className={`flex h-9 items-center justify-center rounded-xs ${dayClass(on, off)} ${d.key === today ? "outline-2 outline-offset-1 outline-ink" : ""}`}
              data-numeric
            >
              {d.day}
            </span>
          );
        })}
      </div>
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-3 rounded-xs bg-accent" /> On duty{schedule?.active ? ` ${hhmmText(schedule.shiftStart)} to ${hhmmText(schedule.shiftEnd)}` : ""}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-3 rounded-xs border-2 border-dashed border-warning-strong" /> Day off
        </span>
      </p>
      {exceptions.some((e) => e.date >= today) ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
          {exceptions
            .filter((e) => e.date >= today)
            .map((e) => {
              const label = exceptionLabel(e);
              return (
                <li key={e.id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                  <span>{label}</span>
                  <RemoveException id={e.id} label={label} />
                </li>
              );
            })}
        </ul>
      ) : null}
      <ExceptionForm today={today} />
    </Card>
  );
}

/** The linked Outlook calendar: when it last synced and why the last sync failed. */
function OutlookCard({ calendar }: Readonly<{ calendar: Awaited<ReturnType<typeof getCalendarFeedStatus>> }>) {
  return (
    <Card>
      <CardTitle>Outlook calendar</CardTitle>
      <p className="m-0 text-sm text-muted">Busy events and their titles are kept so you can see conflicts. Events marked Free are ignored.</p>
      {calendar.connected ? (
        <p className="m-0 text-sm">
          Linked.{" "}
          {calendar.lastFetchedAt ? `Last synced ${dateTime(calendar.lastFetchedAt)}.` : "Not synced yet."}
        </p>
      ) : null}
      {calendar.lastError ? <Notice tone="danger">Last sync failed: {calendar.lastError}</Notice> : null}
      <CalendarLinkForm connected={calendar.connected} />
    </Card>
  );
}

/** The link that puts the person's own details in Outlook, Google or Apple Calendar. */
function CalendarLinkCard({ feed, origin }: Readonly<{ feed: Awaited<ReturnType<typeof calendarTokenStatus>>; origin: string }>) {
  return (
    <Card id="calendar-link">
      <CardTitle>Calendar link</CardTitle>
      <FeedCard
        origin={origin}
        active={feed.active}
        since={feed.createdAt ? dateLabel(feed.createdAt) : null}
        lastUsed={feed.lastUsedAt ? dateLabel(feed.lastUsedAt) : null}
      />
    </Card>
  );
}

/** Profile: contact, W-9, schedule and its preview, calendar link, goal, hidden vendors, alerts, theme. */
type ShiftData = {
  shift: { teamName: string; timeLabel: string } | null;
  options: { teams: Array<{ id: string; name: string }>; times: Array<{ id: string; name: string }> };
  request: ShiftRequest | null;
};

/**
 * The agency shift the person is on, set by a coordinator or approved from their request. A deputy asks for one, or a
 * change, here; staff set their own on their user page. Nothing when the agency has no teams or times and they are on none.
 */
function ShiftSection({ data, required, deputy, today, userId }: Readonly<{ data: ShiftData; required: boolean; deputy: boolean; today: string; userId: string }>) {
  const { shift, options, request } = data;
  const lists = options.teams.length > 0 && options.times.length > 0;
  if (!lists && !shift) return null;
  return (
    <div id="shift" className="flex scroll-mt-24 flex-col gap-2.5 border-b border-divider pb-3.5">
      <p className="m-0">{shift ? `Your shift: ${shift.teamName}, ${shift.timeLabel}.` : "No shift set."}</p>
      {required && !shift && lists ? <p className="m-0 font-semibold">You need a shift to sign up.</p> : null}
      {deputy || shift || !lists ? null : (
        <p className="m-0 text-sm">
          Set your own on <Link href={`/admin/users/${userId}#shift`}>your user page</Link>.
        </p>
      )}
      {request ? (
        <>
          <p className="m-0 text-sm">
            Requested: {request.teamName}, {request.timeLabel}, starting {dayText(request.wantedOn)}. Waiting for a coordinator.
          </p>
          <WithdrawShiftRequest requestId={request.id} />
        </>
      ) : null}
      {deputy && lists ? <ShiftRequestForm teams={options.teams} times={options.times} today={today} hasRequest={request !== null} /> : null}
    </div>
  );
}

type HireDateData = { hireDate: string | null; request: HireDateRequest | null; denied: HireDateRequest | null };

/** What the deputy reads about a request: waiting, or the last one denied and why. */
function HireDateRequestLine({ data }: Readonly<{ data: HireDateData }>) {
  const { request, denied } = data;
  if (request) {
    return (
      <>
        <p className="m-0 text-sm">Sent for approval: {dayText(request.hireDate)}. Waiting for a coordinator.</p>
        <WithdrawHireDateRequest requestId={request.id} />
      </>
    );
  }
  if (!denied) return null;
  return (
    <p className="m-0 text-sm">
      The date you entered, {dayText(denied.hireDate)}, was denied.{denied.decisionNote ? ` Note: ${denied.decisionNote}` : ""} Enter it again below.
    </p>
  );
}

/**
 * Date of hire and years of service. A deputy enters it once for approval; once set only a coordinator changes it.
 * Staff set their own on their user page.
 */
function HireDateCard({ data, deputy, today, now, userId }: Readonly<{ data: HireDateData; deputy: boolean; today: string; now: Date; userId: string }>) {
  const { hireDate } = data;
  let body: React.ReactNode;
  if (hireDate) {
    body = (
      <>
        <p className="m-0">{hireDateText(hireDate, now)}.</p>
        <p className="m-0 text-sm text-muted">Ask a coordinator to correct it.</p>
      </>
    );
  } else if (deputy) {
    body = (
      <>
        <p className="m-0">No date of hire yet. Until one is approved, you count as 0 years of service.</p>
        <HireDateRequestLine data={data} />
        <HireDateForm today={today} hasRequest={data.request !== null} />
      </>
    );
  } else {
    body = (
      <p className="m-0">
        No date of hire set. Set your own on <Link href={`/admin/users/${userId}#hire-date`}>your user page</Link>.
      </p>
    );
  }
  return (
    <Card id="hire-date" className="scroll-mt-24">
      <CardTitle>Date of hire</CardTitle>
      {body}
    </Card>
  );
}

/** The W-9 card, only for an agency that uses W-9s. */
/** Deputies and assistant coordinators only: coordinators and admins grant their own flags on the user page. */
function flagsOnProfile(actor: Actor, tx: Tx): Promise<MyFlag[] | null> {
  return actsAsDeputyOnOwnRecord(actor.role) ? myFlags(actor, tx) : Promise.resolve(null);
}

/** A deputy's flags: the ones they hold, and a request for any other active flag (a coordinator decides on To-do). */
function FlagsCard({ flags }: Readonly<{ flags: MyFlag[] | null }>) {
  if (!flags) return null;
  return (
    <Card id="flags" className="scroll-mt-24">
      <CardTitle>Flags</CardTitle>
      {flags.length === 0 ? (
        <p className="m-0 text-sm text-muted">The agency has no flags.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2.5 p-0" aria-label="Flags">
          {flags.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-col">
                <span>{f.name}</span>
                {f.state === "denied" ? <span className="text-sm text-muted">Not approved{f.reason ? `: ${f.reason}` : ""}</span> : null}
              </span>
              {f.state === "held" ? <Chip tone="success">You have this flag</Chip> : null}
              {f.state === "requested" ? <Chip tone="attention">Requested</Chip> : null}
              {/* Kept while Requested, so the confirmation of a request just sent stays after the page redraws. */}
              {f.state === "held" ? null : <RequestFlag qualificationId={f.id} name={f.name} requestable={f.state === "none" || f.state === "denied"} />}
            </li>
          ))}
        </ul>
      )}
      <p className="m-0 text-xs text-muted">Flags mark training or skills a detail can ask for. A coordinator approves each request.</p>
    </Card>
  );
}

export default async function ProfilePage() {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  const { actor, profile, mode } = shell;
  const vendor = actor.role === "vendor";
  const training = mode === "training";
  // This device's push switch: live only (training sends no push), never for vendors, and only with a push key set.
  const pushKey = !training && !vendor ? (process.env.VAPID_PUBLIC_KEY ?? null) : null;
  const pushActions = { subscribe: subscribePushAction, unsubscribe: unsubscribePushAction };
  const layout = parseLayout((await cookies()).get(LAYOUT_COOKIE)?.value);
  const signIns = (await loadOwnSessions()).map((s) => ({ id: s.id, browser: s.browser, system: s.system, kind: s.kind, signedIn: dateLabel(s.signedInAt), current: s.current }));
  const pushEndpoints = pushKey ? await withTx((tx) => ownPushEndpoints(actor, tx)) : [];
  const now = new Date();
  const p = agencyDateParts(now);
  const settings = await withTx((tx) => getSettings(tx));
  const { weekStartsOn, shiftRequired, staffAddressSelfEdit } = settings;
  const w9mode = w9Mode(settings);
  // The preview starts on the agency's first day of the week.
  const back = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() - weekStartsOn + 7) % 7;
  const weeksFrom = agencyInstant(p.year, p.month, p.day - back, 0, 0);
  const weeksTo = new Date(weeksFrom.getTime() + 28 * DAY_MS + 2 * 3_600_000);

  const data = vendor
    ? null
    : await withTx(async (tx) => {
        const schedule = await getWorkSchedule(actor, tx, actor.userId);
        const exceptions = await listScheduleExceptions(actor, tx, actor.userId);
        const duty = schedule ? dutyIntervals([{ ...schedule, bufferMinutes: 0 }], exceptions, weeksFrom, weeksTo) : dutyIntervals([], exceptions, weeksFrom, weeksTo);
        return {
          contact: await getOwnContact(actor, tx),
          w9: {
            // The current row, with whether its file was deleted, so nothing offers a file that is not there.
            latest: (await w9History(actor, tx, actor.userId)).find((w) => w.current) ?? null,
            approved: await approvedW9(tx, actor.userId),
            requests: await openW9RequestsFor(tx, actor.userId, now),
            // Kept outside Signal 90, the lock names where to send the W-9.
            lock: await readW9Lock(tx, actor.userId, now, w9OutsideEmail(settings)),
          },
          schedule,
          shift: { shift: await personShift(tx, actor.userId), options: await shiftOptions(tx), request: await ownOpenShiftRequest(tx, actor.userId) },
          hire: {
            hireDate: await hireDateOf(tx, actor.userId),
            request: await ownOpenHireDateRequest(tx, actor.userId),
            denied: await lastDeniedHireDateRequest(tx, actor.userId),
          },
          exceptions,
          dutyDays: new Set(duty.map((d) => agencyDayKey(d.startAt))),
          calendar: await getCalendarFeedStatus(actor, tx, actor.userId),
          feed: await calendarTokenStatus(actor, tx),
          goal: await getEarningsGoal(actor, tx, actor.userId),
          hidden: await listHiddenVendors(actor, tx, actor.userId),
          alerts: await alertSettings(actor, tx),
          flags: await flagsOnProfile(actor, tx),
        };
      });

  const today = agencyDayKey(now);
  // The configured app URL, never a request header, so a spoofed Host cannot change the link a person copies.
  const origin = appUrl();
  const days = Array.from({ length: 28 }, (_, i) => {
    const d = agencyDateParts(new Date(weeksFrom.getTime() + i * DAY_MS + 12 * 3_600_000));
    return { key: `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`, day: d.day };
  });
  const leave = new Set(data?.exceptions.filter((e) => e.kind === "off").map((e) => e.date));
  const sch = data?.schedule;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-bold md:text-3xl">Profile</h1>
        <span className="text-muted">{profile.name}</span>
      </div>
      <div className="grid gap-4.5 md:grid-cols-2 md:items-start md:gap-6">
        <Card id="this-device">
          <CardTitle>This device</CardTitle>
          {pushKey ? <PushSwitch vapidKey={pushKey} actions={pushActions} known={pushEndpoints} variant="card" devices={pushEndpoints.length} /> : null}
          {training && !vendor ? <p className="m-0 text-sm text-muted">Push alerts are not sent in training.</p> : null}
          <LayoutSwitch initial={layout} />
          <SignOutButton />
        </Card>
        <Card id="signed-in-on">
          <CardTitle>Signed in on</CardTitle>
          <SignedInOn rows={signIns} signOutOthers={signOutOtherDevicesAction} />
        </Card>
      </div>
      <div className="grid gap-4.5 md:grid-cols-2 md:items-start md:gap-6">
        <div className="flex flex-col gap-4.5">
          {data ? (
            <>
              <Card id="schedule">
                <CardTitle>My schedule</CardTitle>
                <ShiftSection data={data.shift} required={shiftRequired} deputy={actsAsDeputyOnOwnRecord(actor.role)} today={today} userId={actor.userId} />
                <p className="m-0 text-sm text-muted">Private to you. Used to show only details you can work and to recommend details.</p>
                <ScheduleEditor
                  initial={{
                    kind: sch?.kind ?? "rotation",
                    weekdays: sch?.weekdays ?? [1, 2, 3, 4, 5],
                    cycle: sch?.cycle ?? "11001110011000",
                    anchorDate: sch?.anchorDate ?? today,
                    shiftStart: sch?.shiftStart ?? "18:00",
                    shiftEnd: sch?.shiftEnd ?? "06:00",
                    bufferMinutes: sch?.bufferMinutes ?? 30,
                    active: sch?.active ?? false,
                  }}
                />
              </Card>

              <FourWeeks days={days} dutyDays={data.dutyDays} leave={leave} exceptions={data.exceptions} today={today} weekStartsOn={weekStartsOn} weeksFrom={weeksFrom} schedule={sch} />

              <OutlookCard calendar={data.calendar} />

              <CalendarLinkCard feed={data.feed} origin={origin} />
            </>
          ) : null}
        </div>

        <div className="flex flex-col gap-4.5">
          {data ? (
            <>
              <Card id="contact">
                <CardTitle>Contact</CardTitle>
                <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted">Name</dt>
                  <dd className="m-0">{data.contact.name}</dd>
                  <dt className="text-muted">Email</dt>
                  <dd className="m-0 break-all">{data.contact.email}</dd>
                </dl>
                <p className="m-0 text-xs text-muted">To change your name or email, contact the extra duty office.</p>
                <ContactForm phone={data.contact.phone ?? ""} mailingAddress={data.contact.mailingAddress ?? ""} addressLocked={actsAsDeputyOnOwnRecord(actor.role) && !staffAddressSelfEdit} />
              </Card>

              <HireDateCard data={data.hire} deputy={actsAsDeputyOnOwnRecord(actor.role)} today={today} now={now} userId={actor.userId} />

              <ProfileW9 mode={w9mode} email={settings.w9Email} w9={data.w9} />

              <FlagsCard flags={data.flags} />

              <Card id="goal">
                <CardTitle>Goal and hidden vendors</CardTitle>
                <GoalForm dollars={data.goal === null ? "" : String(data.goal / 100)} />
                <div className="flex flex-col gap-1.5 border-t border-divider pt-3">
                  <h3 className="m-0 text-sm font-semibold">Hidden vendors</h3>
                  {data.hidden.length === 0 ? (
                    <p className="m-0 text-sm text-muted">None. Use Hide this vendor on a detail to take a vendor off your lists.</p>
                  ) : (
                    <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
                      {data.hidden.map((h) => (
                        <li key={h.vendorId} className="flex items-center justify-between gap-2 py-1">
                          <span>{h.name}</span>
                          <HideVendorButton vendorId={h.vendorId} vendorName={h.name} undo compact />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </Card>

              <Card id="alerts">
                <CardTitle>Alerts</CardTitle>
                <AlertPrefs types={data.alerts.types} prefs={data.alerts.prefs} agencyOff={data.alerts.agencyOff} />
                <div className="flex flex-col gap-2 border-t border-divider pt-3">
                  <h3 className="m-0 text-sm font-semibold">Quiet hours</h3>
                  <QuietHoursForm enabled={data.alerts.quietHours.enabled} start={data.alerts.quietHours.start} end={data.alerts.quietHours.end} />
                </div>
              </Card>
            </>
          ) : null}

          <Card id="maps">
            <CardTitle>Maps</CardTitle>
            <p className="m-0 text-muted">The app Open in Maps uses for addresses. Ask each time shows Google Maps, Apple Maps and OpenStreetMap.</p>
            <MapsPreferenceControl />
          </Card>
          <Card>
            <CardTitle>Theme</CardTitle>
            <p className="m-0 text-muted">System follows your device. Day or Night applies on every device you sign in to.</p>
            <ThemeToggle initial={profile.themePreference} signedIn />
          </Card>
          <Card>
            <CardTitle>Help</CardTitle>
            <p className="m-0 text-muted">Step-by-step guides with pictures for everything you do in Signal 90.</p>
            <ActionLink href="/help">Help and user manual</ActionLink>
          </Card>
        </div>
      </div>
    </div>
  );
}
