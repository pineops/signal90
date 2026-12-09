"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Icon } from "../icons";

export const WHATS_NEW_HREF = "/help/whats-new";

/**
 * The one-time bar after an update (owner decision 2026-12-02): "Signal 90 was updated. See what's new." It closes
 * when dismissed or when What's new is opened, which both record this version as seen. The layout that shows it is
 * kept across client navigation, so once What's new has been open the bar stays closed here too.
 */
export function UpdateBar({ dismiss }: Readonly<{ dismiss: () => Promise<void> }>) {
  const path = usePathname();
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  const [, start] = useTransition();
  if (path === WHATS_NEW_HREF && !hidden) setHidden(true);
  if (hidden || path === WHATS_NEW_HREF) return null;

  const close = () => {
    setHidden(true);
    start(async () => {
      await dismiss();
      router.refresh();
    });
  };

  return (
    <div data-shell="update-bar" className="border-b border-accent-muted bg-accent-soft text-link">
      <div className="mx-auto flex min-h-11 max-w-310 items-center gap-2 px-5 py-1.5 text-sm md:px-6">
        <Icon name="info" size={18} className="shrink-0" />
        <p className="m-0 min-w-0 flex-1 font-semibold">
          Signal 90 was updated. <Link href={WHATS_NEW_HREF} prefetch={false}>
            See what&apos;s new
          </Link>
        </p>
        <button type="button" onClick={close} className="inline-flex h-11 shrink-0 items-center gap-1 rounded-sm px-2 font-semibold hover:bg-accent-muted/40">
          <Icon name="cross" size={16} />
          Dismiss
        </button>
      </div>
    </div>
  );
}
