"use client";

import { useEffect, useRef } from "react";

/** The heading of the card or section an element sits in. */
function sectionHeading(from: Element): HTMLElement | null {
  return from.closest("article, section")?.querySelector<HTMLElement>("h2, h3") ?? null;
}

function focusHeading(heading: HTMLElement | null) {
  if (!heading?.isConnected) return;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus();
}

const focusLost = () => !document.activeElement || document.activeElement === document.body;

/**
 * Focus for an inline panel that replaces the button that opens it (WCAG 2.4.3). When `open` turns true, focus moves
 * into the panel (give it tabIndex -1); when it turns false, back to the opening button. When an action then removes
 * the button (the row is handled, or the action is no longer offered) and focus fell to the page, focus goes to the
 * heading of its card or section, or to the page's heading when that went too. A button with an `id` that comes back
 * under the same id (its part of the page was rebuilt, for example after saving) gets focus back instead.
 */
export function usePanelFocus<P extends HTMLElement = HTMLDivElement, T extends HTMLElement = HTMLButtonElement>(open: boolean) {
  const panelRef = useRef<P | null>(null);
  const triggerRef = useRef<T | null>(null);
  const was = useRef(open);
  // Where to go when the panel and button are gone, found while they were on the page. Never looked up afresh
  // afterwards, so a hook that was never on the page, or a page left behind, moves nothing.
  const heading = useRef<HTMLElement | null>(null);
  const pageHeading = useRef<HTMLElement | null>(null);
  // The panel, or the button's wrapper (so a sibling action such as Grant beside Deny counts as this hook's).
  const region = useRef<HTMLElement | null>(null);
  // Focus last went into the region: this hook is the one to put it back. Set when focus arrives, so a busy button
  // that is disabled (and drops focus to the page) still counts.
  const held = useRef(false);
  // The opening button's id, if it has one, to find its replacement when this part of the page is rebuilt.
  const triggerId = useRef("");
  // The page the panel was last on, so a removal because the person left the page moves nothing on the next one.
  const path = useRef("");
  const fallback = () => (heading.current?.isConnected ? heading.current : pageHeading.current);

  useEffect(() => {
    const from = panelRef.current ?? triggerRef.current;
    if (from) {
      heading.current = sectionHeading(from);
      pageHeading.current = document.querySelector<HTMLElement>("main h1");
      region.current = panelRef.current ?? triggerRef.current?.parentElement ?? null;
    }
    if (triggerRef.current?.id) triggerId.current = triggerRef.current.id;
    path.current = location.pathname;
    // After the other panels' effects, so a sibling panel that took the button's place (and focus) is left alone.
    const fallBack = () =>
      setTimeout(() => {
        if (held.current && focusLost()) focusHeading(fallback());
      }, 0);
    if (was.current !== open) {
      was.current = open;
      if (open) panelRef.current?.focus();
      else if (triggerRef.current) triggerRef.current.focus();
      // The action that closed the panel also removed its button (for example the last payment recorded).
      else if (held.current) fallBack();
    } else if (!from && held.current) {
      // Still mounted, but the button went with the action (for example Mark paid once paid).
      fallBack();
    }
    const active = document.activeElement;
    if (active && region.current?.contains(active)) held.current = true;
  });

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const onFocusIn = (e: FocusEvent) => {
      held.current = Boolean(region.current?.contains(e.target as Node));
    };
    document.addEventListener("focusin", onFocusIn);
    return () => {
      mounted.current = false;
      document.removeEventListener("focusin", onFocusIn);
      const section = heading.current;
      const page = pageHeading.current;
      const id = triggerId.current;
      const where = path.current;
      // Only the hook that held focus moves it, so two panels removed together do not both act.
      const owned = held.current;
      // After the removal settles, and only if it really unmounted (a development remount sets mounted again): only
      // when focus fell to the page, never away from where the person moved it.
      setTimeout(() => {
        if (mounted.current || !owned || !focusLost()) return;
        const again = id && location.pathname === where ? document.getElementById(id) : null;
        if (again) again.focus();
        else focusHeading(section?.isConnected ? section : page);
      }, 0);
    };
  }, []);

  return { panelRef, triggerRef };
}
