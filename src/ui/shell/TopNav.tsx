"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ThemePreference } from "@/domain/users/profile";
import { AgencyLogo, type AgencyLogoData } from "../components/AgencyLogo";
import { Icon } from "../icons";
import { ThemeToggle } from "../theme-toggle";
import { AlertsBell } from "./AlertsBell";
import { activeHref, type NavItem } from "./nav";
import type { PracticeRole } from "@/domain/training/mode";
import { TrainingSwitch } from "./TrainingSwitch";
import { PushSwitch } from "./PushSwitch";
import type { PushActions } from "./push-device";
import { SignOutButton } from "./SignOutButton";

const ITEM =
  "block rounded-sm px-3 py-2 text-body font-medium text-muted no-underline transition-colors duration-150 hover:text-ink pointer-coarse:py-3 aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-link";

/**
 * Desktop navigation, 768 px and up: brand, every section, theme and the profile avatar. Coordinators and admins get
 * the same sections as deputies, then their staff sections after a 1 px separator.
 */
export function TopNav({
  home,
  items,
  staff = [],
  name,
  initials,
  coordinator,
  theme,
  unreadAlerts,
  switchMode,
  trainingRoles = [],
  logo = null,
  push = null,
  pushActions,
}: Readonly<{
  home: string;
  items: NavItem[];
  /** Coordinators and admins: their staff sections (see ShellNav.staff). */
  staff?: NavItem[];
  name: string;
  initials: string;
  /** Coordinators and admins wear the coordinator color on their avatar. */
  coordinator: boolean;
  theme: ThemePreference;
  /** Unread in-app alerts, for the bell's badge. */
  unreadAlerts: number;
  /** Training mode's switch: passed only for staff, in live mode, where training is set up. */
  switchMode?: (role: PracticeRole) => Promise<{ ok: true } | { ok: false; error: string }>;
  /** The roles the switch offers (practiceRolesFor the signed-in person). */
  trainingRoles?: readonly PracticeRole[];
  /** This device's push switch: the public key and the person's endpoints; null hides it (training, vendors, no key). */
  push?: { key: string; known: readonly string[] } | null;
  /** The push actions behind the switch and the sign-out clean-up. */
  pushActions: PushActions;
  /** The agency logo, shown before the brand in its square or wide slot. */
  logo?: AgencyLogoData | null;
}>) {
  const pathname = usePathname();
  const active = activeHref([...items, ...staff], pathname);
  const helpOpen = pathname === "/help" || pathname.startsWith("/help/");
  return (
    <header data-shell="top-nav" className="hidden border-b border-line bg-surface md:block">
      <div className="mx-auto flex min-h-16 max-w-310 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-6 py-2">
        <div className="flex flex-wrap items-center gap-x-5.5 gap-y-1">
          <Link href={home} data-nav-item className="flex items-center gap-2.5 text-lg font-bold text-ink no-underline hover:text-ink">
            {logo ? <AgencyLogo logo={logo} place="header" /> : null}
            Signal 90
          </Link>
          <nav aria-label="Main" className="flex flex-wrap items-center gap-y-1">
            <ul className="m-0 flex list-none flex-wrap gap-0.5 p-0">
              {items.map((i) => (
                <li key={i.href}>
                  <Link href={i.href} aria-current={i.href === active ? "page" : undefined} data-nav-item className={ITEM}>
                    {i.label}
                  </Link>
                </li>
              ))}
            </ul>
            {staff.length ? (
              <ul aria-label="Staff" data-nav-group="staff" className="m-0 ml-2 flex list-none flex-wrap gap-0.5 border-l border-line p-0 pl-2">
                {staff.map((i) => (
                  <li key={i.href}>
                    <Link href={i.href} aria-current={i.href === active ? "page" : undefined} data-nav-item className={ITEM}>
                      {i.label}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
          </nav>
        </div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {switchMode ? <TrainingSwitch switchMode={switchMode} roles={trainingRoles} /> : null}
          <ThemeToggle initial={theme} signedIn compact />
          <Link
            href="/help"
            aria-label="Help"
            aria-current={active === undefined && helpOpen ? "page" : undefined}
            data-nav-item
            className="flex size-9 items-center justify-center rounded-full border border-line bg-surface text-ink no-underline hover:bg-subtle hover:text-ink pointer-coarse:size-11"
          >
            <Icon name="help" size={20} />
          </Link>
          <AlertsBell unread={unreadAlerts} />
          {push ? <PushSwitch vapidKey={push.key} actions={pushActions} known={push.known} variant="header" /> : null}
          <Link
            href="/profile"
            data-nav-item
            className={`flex size-9 items-center justify-center rounded-full text-sm font-bold no-underline pointer-coarse:size-11 ${
              coordinator ? "bg-coordinator-soft text-coordinator-ink hover:text-coordinator-ink" : "bg-accent-soft text-link"
            }`}
          >
            {initials}
            <span className="sr-only"> Profile, {name}</span>
          </Link>
          <SignOutButton compact />
        </div>
      </div>
    </header>
  );
}
