"use client";

import { useState, useSyncExternalStore } from "react";
import { desktopSiteSuspected, type LayoutMode } from "../layout-mode";
import { chooseLayout } from "./LayoutSwitch";

const DISMISS_KEY = "ed-desktop-site-note";
const noSubscribe = () => () => {};

function dismissedBefore(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === "dismissed";
  } catch {
    return false;
  }
}

/**
 * A phone showing the desktop layout without choosing it: the browser's Desktop site setting is on, which the app
 * cannot override, so the note says where to turn it off. Dismissed once per device.
 */
export function DesktopSiteNote({ layout }: Readonly<{ layout: LayoutMode }>) {
  const suspected = useSyncExternalStore(
    noSubscribe,
    () =>
      desktopSiteSuspected({ coarse: matchMedia("(pointer: coarse)").matches, screenWidth: screen.width, innerWidth: window.innerWidth, layout }) && !dismissedBefore(),
    () => false,
  );
  const [hidden, setHidden] = useState(false);
  if (!suspected || hidden) return null;

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, "dismissed");
    } catch {
      // Private browsing: the note comes back next visit.
    }
    setHidden(true);
  };

  return (
    <div data-shell="desktop-site-note" className="flex flex-wrap items-center gap-3 border-b border-warning-line bg-warning-soft px-5 py-3 text-sm text-warning-ink">
      <output className="m-0 block min-w-0 flex-1">Chrome is showing the desktop site. To get the phone layout, open Chrome&apos;s ⋮ menu and turn off Desktop site.</output>
      <div className="flex gap-2">
        <button type="button" onClick={() => chooseLayout("desktop")} className="h-11 rounded-sm px-3 font-semibold hover:bg-warning-line/40">
          Keep desktop layout
        </button>
        <button type="button" onClick={dismiss} className="h-11 rounded-sm px-3 font-semibold hover:bg-warning-line/40">
          Dismiss
        </button>
      </div>
    </div>
  );
}
