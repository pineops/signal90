"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { DivIcon, Map as LeafletMapType, Marker } from "leaflet";
import { attributionHtml } from "@/ui/components/map-attribution";
import { GROUP_PX, groupMark, groupPins, splitView, type MapPin, type PinGroup } from "@/ui/components/pin-groups";
import { guardWheelZoom, markZoom, useWheelHint, WheelHint } from "@/ui/components/wheel-zoom";

/** A character as an HTML numeric entity, for the pin label markup. */
const entity = (c: string) => `&#${c.codePointAt(0)};`;

/**
 * OpenStreetMap tiles through Leaflet, with the agency's tile URL and attribution from settings. Pins are
 * keyboard-focusable buttons named in words. With `onSelect` they are dots, joined into numbered circles that break up as
 * the map zooms in: choosing a dot, or a circle whose pins share one place, calls it. Without it each pin shows its label. The page always lists the same
 * places in text too, so the map is never the only way in.
 */
export function LeafletMap({
  tileUrl,
  attribution,
  pins,
  label,
  onSelect,
  className = "h-80",
  zoom = 13,
  center,
  wheel = "guarded",
}: Readonly<{
  tileUrl: string;
  attribution: string;
  pins: MapPin[];
  label: string;
  onSelect?: (ids: string[]) => void;
  className?: string;
  zoom?: number;
  /** Where the map opens with no pins (the agency's default center from settings). */
  center: { lat: number; lng: number; zoom: number };
  /** "page": the map is the page (/map), so a plain wheel always zooms; "guarded": see guardWheelZoom. */
  wheel?: "page" | "guarded";
}>) {
  const box = useRef<HTMLElement>(null);
  const map = useRef<LeafletMapType | null>(null);
  const select = useRef(onSelect);
  useLayoutEffect(() => {
    select.current = onSelect;
  });
  const grouped = onSelect !== undefined;
  const hint = useWheelHint();
  const showHint = hint.show;

  useEffect(() => {
    let alive = true;
    let unguard = () => {};
    void import("leaflet").then((L) => {
      if (!alive || !box.current) return;
      map.current?.remove();
      const m = L.map(box.current, { scrollWheelZoom: wheel === "page", attributionControl: true });
      map.current = m;
      if (wheel === "guarded") unguard = guardWheelZoom(m, box.current, showHint);
      markZoom(m, box.current);
      // Only the agency's attribution from settings (the tile provider's credit); no library badge.
      m.attributionControl.setPrefix(false);
      L.tileLayer(tileUrl, { attribution: attributionHtml(attribution), maxZoom: 19 }).addTo(m);
      const mark = (at: { lat: number; lng: number }, name: string, icon: DivIcon, choose?: () => void) => {
        const mk = L.marker([at.lat, at.lng], { icon, keyboard: true, title: name, alt: name, riseOnHover: true });
        // Leaflet makes the pin's element only once the map has a view (set below), so name it when it is added.
        mk.on("add", () => {
          const el = mk.getElement();
          el?.setAttribute("role", "button");
          el?.setAttribute("aria-label", name);
          // Leaflet calls no click for a key press on a marker.
          el?.addEventListener("keydown", (e) => {
            if (!choose || (e.key !== "Enter" && e.key !== " ")) return;
            e.preventDefault();
            choose();
          });
        });
        if (choose) mk.on("click", choose);
        return mk.addTo(m);
      };
      if (pins.length === 1) m.setView([pins[0].lat, pins[0].lng], zoom);
      else if (pins.length > 1) m.fitBounds(L.latLngBounds(pins.map((p) => [p.lat, p.lng] as [number, number])).pad(0.2));
      else m.setView([center.lat, center.lng], center.zoom);
      if (!grouped) {
        for (const p of pins) mark(p, p.name, L.divIcon({ className: "ed-pin", html: `<span class="ed-pin-label ed-pin-${p.tone ?? "pay"}">${p.label.replace(/[&<>"]/g, entity)}</span>`, iconSize: undefined, iconAnchor: [0, 0] }));
        return;
      }
      let drawn: Array<{ marker: Marker; group: PinGroup }> = [];
      const draw = () => {
        // A mark that had the focus gives it to the mark its first pin is in now.
        const focused = drawn.find((d) => d.marker.getElement() === document.activeElement)?.group.pins[0].id;
        for (const d of drawn) d.marker.remove();
        const z = m.getZoom();
        drawn = groupPins(pins, z).map((group) => {
          const { dot, name } = groupMark(group, z);
          const icon = L.divIcon({ className: "ed-mark", html: dot, iconSize: [GROUP_PX, GROUP_PX] });
          const choose = () => {
            const to = group.pins.length > 1 ? splitView(group, z) : null;
            if (to) m.setView([to.lat, to.lng], to.zoom, { animate: !matchMedia("(prefers-reduced-motion: reduce)").matches });
            else select.current?.(group.pins.map((p) => p.id));
          };
          return { group, marker: mark(group, name, icon, choose) };
        });
        if (focused) drawn.find((d) => d.group.pins.some((p) => p.id === focused))?.marker.getElement()?.focus({ preventScroll: true });
      };
      draw();
      m.on("zoomend", draw);
    });
    return () => {
      alive = false;
      unguard();
      map.current?.remove();
      map.current = null;
    };
  }, [tileUrl, attribution, pins, zoom, center.lat, center.lng, center.zoom, wheel, showHint, grouped]);

  return (
    <div className="relative z-0 overflow-hidden rounded-xl md:rounded-2xl">
      <section ref={box} aria-label={label} className={`ed-map relative z-0 w-full overflow-hidden rounded-xl border border-line md:rounded-2xl ${className}`} />
      {wheel === "guarded" ? <WheelHint visible={hint.visible} /> : null}
    </div>
  );
}
