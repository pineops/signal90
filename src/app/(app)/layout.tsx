import Link from "next/link";
import { SessionWarning } from "@/ui/shell/SessionWarning";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { withTx } from "@/ui/shell/request";
import { unreadAlertCount } from "@/domain/notifications/inbox";
import { loadShell } from "@/ui/shell/load-shell";
import { navFor } from "@/ui/shell/nav";
import { isVendorManager } from "@/domain/auth/policy";
import { PhoneHeader } from "@/ui/shell/PhoneHeader";
import { ScrollMemory } from "@/ui/shell/ScrollMemory";
import { TabBar } from "@/ui/shell/TabBar";
import { TopNav } from "@/ui/shell/TopNav";
import { MapsPreferenceProvider } from "@/ui/components/MapsLink";
import { MapConfigProvider } from "@/ui/components/MapConfig";
import { getSettings } from "@/domain/settings/settings";
import { mapConfigFor } from "@/domain/settings/map-provider";
import { googleKeyProblem } from "@/domain/vendors/geocode";
import { agencyLogoInfo } from "@/domain/settings/logo";
import { THEME_COOKIE, ThemeSync, parseTheme } from "@/ui/theme";
import { trainingConfigured } from "@/db/client";
import { appEnvFromProcess } from "@/lib/env";
import { PRACTICE_ROLE_LABELS, practiceRolesFor } from "@/domain/training/mode";
import { canOpenOutbox } from "@/domain/training/outbox";
import { TrainingBanner } from "@/ui/shell/TrainingSwitch";
import { AckBar } from "@/ui/shell/AckBar";
import { pendingAcknowledgements } from "@/domain/messages/acknowledgements";
import { ackBannerText } from "@/domain/messages/ack-text";
import { backToLiveAction, switchToTrainingAction } from "@/ui/shell/training-actions";
import { DesktopSiteNote } from "@/ui/shell/DesktopSiteNote";
import { LAYOUT_COOKIE, parseLayout } from "@/ui/layout-mode";
import { ownPushEndpoints } from "@/domain/notifications/prefs";
import { subscribePushAction, unsubscribePushAction } from "./_personnel/actions";
import { showsUpdateBar, whatsNewSeen } from "@/domain/whats-new/seen";
import { UpdateBar } from "@/ui/shell/UpdateBar";
import { AgencyTimeZone } from "@/ui/shell/AgencyTimeZone";
import { dismissUpdateAction } from "./help/whats-new/actions";
import { isStaff } from "@/domain/auth/roles";

/**
 * The signed-in shell: top nav from 768 px, a bottom tab bar below it, both
 * built from the person's role. The profile's theme wins over this device's
 * cookie. Under 768 px it is an app shell pinned to the window's edges (not a
 * 100dvh height, which Android Chrome could keep from a passing window size
 * and push the tab bar off the screen), with the header and tab bar as static
 * rows and only main scrolling, so the document never scrolls and mobile
 * browser toolbars stay put.
 */
export default async function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  const { actor, profile, mode, practiceRole, userRole } = shell;
  const training = mode === "training";
  // Staff switch from the top bar while live; in training the banner takes them back.
  const canSwitch = !training && isStaff(userRole) && trainingConfigured();
  const jar = await cookies();
  const cookieTheme = parseTheme(jar.get(THEME_COOKIE)?.value);
  const layout = parseLayout(jar.get(LAYOUT_COOKIE)?.value);
  // This device's push switch: live only (training sends no push), never for vendors, and only with a push key set.
  const pushKey = !training && actor.role !== "vendor" ? (process.env.VAPID_PUBLIC_KEY ?? null) : null;
  // The page's script nonce (src/proxy.ts), for the one inline script.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const staff = isStaff(actor.role);
  const { unreadAlerts, settings, logo, acks, pushEndpoints, seen } = await withTx(async (tx) => ({
    unreadAlerts: await unreadAlertCount(actor, tx),
    // Messages waiting for this person's acknowledgement: a thin bar on every page until each is acknowledged.
    acks: await pendingAcknowledgements(actor, tx),
    settings: await getSettings(tx),
    pushEndpoints: pushKey ? await ownPushEndpoints(actor, tx) : [],
    // The newest update this person has seen, for the one-time update bar.
    seen: await whatsNewSeen(actor, tx),
    // Last: a logo that cannot be read leaves the header as text, and a failed logo write must not abort a query after it.
    logo: await agencyLogoInfo(tx).catch(() => null),
  }));
  // The Outbox shows where email is kept instead of sent: training, staging, and (admins) while outgoing email is paused.
  const nav = navFor(actor.role, { outbox: (mode === "training" || appEnvFromProcess() === "staging" || settings.email.paused) && canOpenOutbox(actor, mode), manager: isVendorManager(actor) });
  const ack = ackBannerText(acks);
  const updated = showsUpdateBar(actor.role, settings, seen, mode);
  // The browser key only (a public key, restricted by website); a refused server key shows staff a warning too.
  const mapConfig = mapConfigFor(settings, { staff, extraWarning: googleKeyProblem()?.message });

  return (
    <AgencyTimeZone zone={settings.agencyTimeZone}>
      <MapsPreferenceProvider initial={profile.mapsApp}>
        <MapConfigProvider value={mapConfig}>
          <div data-shell="app" className="relative flex flex-col max-md:fixed max-md:inset-0 max-md:overflow-hidden max-md:[@media(max-height:499px)]:static max-md:[@media(max-height:499px)]:overflow-visible">
            {profile.themePreference !== cookieTheme ? <ThemeSync theme={profile.themePreference} nonce={nonce} /> : null}
            <a
              href="#main"
              className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-surface focus:px-4 focus:py-2.5 focus:font-semibold focus:shadow-float"
            >
              Skip to content
            </a>
            {training ? <TrainingBanner roleLabel={practiceRole ? PRACTICE_ROLE_LABELS[practiceRole] : "Personnel"} backToLive={backToLiveAction} /> : null}
            <TopNav
              home={nav.home}
              items={nav.desktop}
              staff={nav.staff}
              name={profile.name}
              initials={profile.initials}
              coordinator={staff}
              theme={profile.themePreference}
              unreadAlerts={unreadAlerts}
              logo={logo}
              switchMode={canSwitch ? switchToTrainingAction : undefined}
              trainingRoles={practiceRolesFor(userRole)}
              push={pushKey ? { key: pushKey, known: pushEndpoints } : null}
              pushActions={{ subscribe: subscribePushAction, unsubscribe: unsubscribePushAction }}
            />
            <DesktopSiteNote layout={layout} />
            {/* Deputies have the bell on Home; staff and vendors get it above every page. */}
            {staff || actor.role === "vendor" ? <PhoneHeader home={nav.home} unreadAlerts={unreadAlerts} logo={logo} /> : null}
            {ack ? <AckBar text={ack.title} href={ack.href} /> : null}
            {updated ? <UpdateBar dismiss={dismissUpdateAction} /> : null}
            <main
              id="main"
              className="relative mx-auto w-full max-w-310 px-5 pt-5 pb-7 max-md:min-h-0 max-md:flex-1 max-md:overflow-y-auto max-md:overscroll-contain max-md:[@media(max-height:499px)]:overflow-visible md:px-6 md:pt-6.5 md:pb-12"
            >
              {children}
              <p className="m-0 mt-10 text-center text-xs text-muted print:hidden">
                <Link href="/accessibility" prefetch={false}>
                  Accessibility
                </Link>
              </p>
            </main>
            <TabBar nav={nav} />
            <SessionWarning />
            {/* useSearchParams needs a Suspense boundary so pages can still render on the server. */}
            <Suspense fallback={null}>
              <ScrollMemory />
            </Suspense>
          </div>
        </MapConfigProvider>
      </MapsPreferenceProvider>
    </AgencyTimeZone>
  );
}
