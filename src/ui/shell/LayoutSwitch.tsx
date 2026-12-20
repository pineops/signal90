"use client";

import { useId, useSyncExternalStore } from "react";
import { layoutCookie, offersLayoutSwitch, type LayoutMode } from "../layout-mode";

const OPTIONS: Array<{ value: LayoutMode; label: string; help: string }> = [
  { value: null, label: "Automatic", help: "Fits the screen. Saved on this device only." },
  { value: "desktop", label: "Desktop", help: "Always the full layout. Zoom out to see it all." },
];

const noSubscribe = () => () => {};
const offeredHere = () => offersLayoutSwitch({ coarse: matchMedia("(pointer: coarse)").matches, screenWidth: screen.width });

/** Sets this device's layout cookie and reloads, so the server sends the new page width. */
export function chooseLayout(mode: LayoutMode): void {
  document.cookie = layoutCookie(mode);
  window.location.reload();
}

/** Automatic or Desktop for this phone or tablet; shown only on touch screens narrower than a laptop. */
export function LayoutSwitch({ initial }: Readonly<{ initial: LayoutMode }>) {
  const offered = useSyncExternalStore(noSubscribe, offeredHere, () => false);
  const name = useId();
  if (!offered) return null;
  const current = OPTIONS.find((o) => o.value === initial) ?? OPTIONS[0];
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${name}-label`} className="font-medium">
        Layout
      </span>
      <div role="radiogroup" aria-labelledby={`${name}-label`} className="inline-flex w-fit gap-0.5 rounded-md border border-line bg-surface p-0.5">
        {OPTIONS.map((o) => (
          <label
            key={o.label}
            className={[
              "relative flex h-10 cursor-pointer items-center rounded-sm px-3 text-sm font-medium text-muted pointer-coarse:h-11",
              "has-checked:bg-accent-soft has-checked:font-semibold has-checked:text-link",
              "has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-focus",
            ].join(" ")}
          >
            <input
              type="radio"
              name={name}
              className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-sm opacity-0"
              checked={o.value === initial}
              onChange={() => chooseLayout(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>
      <p className="m-0 text-sm text-muted">{current.help}</p>
    </div>
  );
}
