"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { MapConfig } from "./MapConfig";
import { baseOptions, googleFailed, guardGoogleWheel, htmlPin, loadGoogleMaps, MAP_TYPES, markGoogle, onGoogleFailure, type GMap, type GoogleMaps, type HtmlPin, type MapTypeId } from "./google-maps";
import { groupMark, groupPins, splitView, type MapPin, type PinGroup } from "./pin-groups";
import { useWheelHint, WheelHint } from "./wheel-zoom";
import { PinMoved } from "./PinMoved";

type GoogleState = { state: "off" | "loading" | "ready" | "failed"; maps: GoogleMaps | null };
const OFF: GoogleState = { state: "off", maps: null };

/** Whether the agency uses Google and, once loaded, its API: "off" for OpenStreetMap, "failed" to fall back to it. */
export function useGoogleMaps(config: MapConfig | null): GoogleState {
  const google = config?.provider === "google" ? config.google : null;
  const [s, setS] = useState<GoogleState>(google ? { state: "loading", maps: null } : OFF);
  const key = google?.browserKey;
  const url = google?.scriptUrl;
  useEffect(() => {
    if (!key || !url) return;
    let alive = true;
    const stop = onGoogleFailure(() => alive && setS({ state: "failed", maps: null }));
    // After an earlier failure on the page this rejects at once.
    loadGoogleMaps({ browserKey: key, scriptUrl: url }).then(
      (maps) => alive && !googleFailed() && setS({ state: "ready", maps }),
      () => alive && setS({ state: "failed", maps: null }),
    );
    return () => {
      alive = false;
      stop();
    };
  }, [key, url]);
  return key && url ? s : OFF;
}

/** Street, Satellite or Hybrid, as a segmented control of native radios above a Google map. */
export function MapTypeControl({ value, onChange }: Readonly<{ value: MapTypeId; onChange: (v: MapTypeId) => void }>) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label="Map type" className="inline-flex w-fit gap-0.5 rounded-md border border-line bg-surface p-0.5">
      {MAP_TYPES.map((t) => (
        <label
          key={t.id}
          className="relative flex h-9 cursor-pointer items-center justify-center rounded-sm px-3 text-sm font-medium text-muted has-checked:bg-accent-soft has-checked:font-semibold has-checked:text-link has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-focus not-has-checked:hover:text-ink pointer-coarse:h-11"
        >
          <input type="radio" name={name} className="absolute inset-0 m-0 cursor-pointer appearance-none rounded-sm opacity-0" checked={value === t.id} onChange={() => onChange(t.id)} />
          {t.label}
        </label>
      ))}
    </div>
  );
}

/** A character as an HTML numeric entity, for the pin label markup. */
const entity = (c: string) => `&#${c.codePointAt(0)};`;

/** A focusable button named in words, with its markup. */
function markElement(className: string, name: string, html: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  el.setAttribute("role", "button");
  el.setAttribute("tabindex", "0");
  el.setAttribute("aria-label", name);
  el.title = name;
  el.innerHTML = html;
  return el;
}

/** A labeled pin element: the same pill as the OpenStreetMap pins. */
const pinElement = (label: string, name: string, tone: string) => markElement("ed-pin ed-gpin", name, `<span class="ed-pin-label ed-pin-${tone}">${label.replace(/[&<>"]/g, entity)}</span>`);

/**
 * A Google map with pins, the Google twin of LeafletMap: the same dots and numbered circles with `onSelect`, the same
 * labeled pins without it, all keyboard-focusable buttons. Street, Satellite and Hybrid sit above it. Google draws its own logo and credits.
 */
export function GooglePinsMap({
  maps,
  pins,
  label,
  onSelect,
  className,
  zoom,
  center,
  wheel,
}: Readonly<{
  maps: GoogleMaps;
  pins: MapPin[];
  label: string;
  onSelect?: (ids: string[]) => void;
  className: string;
  zoom: number;
  center: { lat: number; lng: number; zoom: number };
  wheel: "page" | "guarded";
}>) {
  const box = useRef<HTMLElement>(null);
  const map = useRef<GMap | null>(null);
  const select = useRef(onSelect);
  const grouped = onSelect !== undefined;
  const [type, setType] = useState<MapTypeId>("roadmap");
  // A map drawn again (new pins) starts on the type chosen, not Street.
  const typeNow = useRef(type);
  useLayoutEffect(() => {
    select.current = onSelect;
    typeNow.current = type;
  });
  const hint = useWheelHint();
  const showHint = hint.show;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const m = new maps.Map(el, { ...baseOptions({ lat: center.lat, lng: center.lng }, center.zoom, typeNow.current), scrollwheel: wheel === "page" });
    map.current = m;
    markGoogle(m, el);
    const unguard = wheel === "guarded" ? guardGoogleWheel(m, el, showHint) : () => {};
    if (pins.length === 1) {
      m.setCenter({ lat: pins[0].lat, lng: pins[0].lng });
      m.setZoom(zoom);
    } else if (pins.length > 1) {
      const b = new maps.LatLngBounds();
      for (const p of pins) b.extend({ lat: p.lat, lng: p.lng });
      m.fitBounds(b, 48);
    }
    const place = (at: { lat: number; lng: number }, pinEl: HTMLElement) => {
      const pin = htmlPin(maps, { lat: at.lat, lng: at.lng }, pinEl);
      pin.setMap(m);
      return pin;
    };
    let drawn: Array<{ pin: HtmlPin; group: PinGroup }> = [];
    const draw = () => {
      // A mark that had the focus gives it to the mark its first pin is in now.
      const focused = drawn.find((d) => d.pin.el === document.activeElement)?.group.pins[0].id;
      for (const d of drawn) d.pin.setMap(null);
      const z = m.getZoom() ?? zoom;
      drawn = groupPins(pins, z).map((group) => {
        const { html, name } = groupMark(group, z);
        const el = markElement("ed-mark ed-gpin ed-gmark", name, html);
        const choose = () => {
          const to = group.pins.length > 1 ? splitView(group, z) : null;
          if (to) {
            m.setCenter({ lat: to.lat, lng: to.lng });
            m.setZoom(to.zoom);
          } else select.current?.(group.pins.map((p) => p.id));
        };
        el.addEventListener("click", choose);
        el.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            choose();
          }
        });
        return { group, pin: place(group, el) };
      });
      const next = focused ? drawn.find((d) => d.group.pins.some((p) => p.id === focused)) : undefined;
      // Google adds a mark's element to the page a moment after setMap.
      if (next) requestAnimationFrame(() => next.pin.el.focus({ preventScroll: true }));
    };
    const labeled = grouped ? [] : pins.map((p) => place(p, pinElement(p.label, p.name, p.tone ?? "pay")));
    if (grouped) {
      draw();
      m.addListener("zoom_changed", draw);
    }
    return () => {
      unguard();
      for (const p of [...labeled, ...drawn.map((d) => d.pin)]) p.setMap(null);
      maps.event.clearInstanceListeners(m);
      map.current = null;
    };
  }, [maps, pins, zoom, center.lat, center.lng, center.zoom, wheel, showHint, grouped]);

  useEffect(() => map.current?.setMapTypeId(type), [type]);

  return (
    <div className="flex flex-col gap-2">
      <MapTypeControl value={type} onChange={setType} />
      <div className="relative z-0 overflow-hidden rounded-xl md:rounded-2xl">
        <section ref={box} aria-label={label} data-map-provider="google" data-map-type={type} className={`ed-map relative z-0 w-full overflow-hidden rounded-xl border border-line md:rounded-2xl ${className}`} />
        {wheel === "guarded" ? <WheelHint visible={hint.visible} /> : null}
      </div>
    </div>
  );
}

/** About 10 metres at these latitudes: one arrow-key press. */
const STEP = 0.0001;
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The Google twin of PinPicker: one draggable pin. Dragging the pin, tapping the map, or focusing the pin and pressing
 * the arrow keys moves it; every move calls `onMove`. With no point yet it opens on the agency's default center.
 */
export function GooglePinPicker({ maps, config, point, onMove, label }: Readonly<{ maps: GoogleMaps; config: MapConfig; point: { lat: number; lng: number } | null; onMove: (p: { lat: number; lng: number }) => void; label: string }>) {
  const box = useRef<HTMLElement>(null);
  const map = useRef<GMap | null>(null);
  const pin = useRef<HtmlPin | null>(null);
  const move = useRef(onMove);
  const [type, setType] = useState<MapTypeId>("roadmap");
  const typeNow = useRef(type);
  useLayoutEffect(() => {
    move.current = onMove;
    typeNow.current = type;
  });
  const hint = useWheelHint();
  const showHint = hint.show;
  const lat = point?.lat ?? null;
  const lng = point?.lng ?? null;
  const [ready, setReady] = useState(false);
  const placed = useRef(false);
  const [moves, setMoves] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    placed.current = false;
    const m = new maps.Map(el, baseOptions({ lat: config.center.lat, lng: config.center.lng }, config.center.zoom, typeNow.current));
    map.current = m;
    markGoogle(m, el);
    const unguard = guardGoogleWheel(m, el, showHint);
    m.addListener("click", (e) => {
      if (e.latLng) move.current({ lat: round(e.latLng.lat()), lng: round(e.latLng.lng()) });
    });
    const pinEl = pinElement("Pin", `${label}. Drag, or use the arrow keys, to move it.`, "plain");
    const p = htmlPin(maps, { lat: config.center.lat, lng: config.center.lng }, pinEl);
    pin.current = p;
    pinEl.addEventListener("keydown", (e) => {
      const d = ({ ArrowUp: [STEP, 0], ArrowDown: [-STEP, 0], ArrowLeft: [0, -STEP], ArrowRight: [0, STEP] } as Record<string, number[]>)[e.key];
      if (!d) return;
      e.preventDefault();
      const at = p.position();
      move.current({ lat: round(at.lat + d[0]), lng: round(at.lng + d[1]) });
      setMoves((n) => n + 1);
    });
    // Dragging: the pin follows the pointer; the map does not pan meanwhile. A press that does not move is a click
    // (it still counts as a click into the map for the wheel rule) and leaves the pin where it is. A drag the browser
    // cancels (an orientation change, say) puts the pin back and commits nothing; every end gives the map back.
    let endDrag: (() => void) | null = null;
    pinEl.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      endDrag?.();
      const start = { x: e.clientX, y: e.clientY };
      const from = p.position();
      pinEl.setPointerCapture(e.pointerId);
      m.setOptions({ draggable: false, gestureHandling: "none" });
      const rect = el.getBoundingClientRect();
      const at = (ev: PointerEvent) => p.getProjection()?.fromContainerPixelToLatLng({ x: ev.clientX - rect.left, y: ev.clientY - rect.top }) ?? null;
      const onMovePointer = (ev: PointerEvent) => {
        const ll = at(ev);
        if (ll) p.setPosition({ lat: ll.lat(), lng: ll.lng() });
      };
      const end = () => {
        pinEl.removeEventListener("pointermove", onMovePointer);
        pinEl.removeEventListener("pointerup", onUp);
        pinEl.removeEventListener("pointercancel", onCancel);
        m.setOptions({ draggable: true, gestureHandling: "greedy" });
        endDrag = null;
      };
      function onUp(ev: PointerEvent) {
        end();
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 3) return;
        const ll = at(ev);
        if (ll) move.current({ lat: round(ll.lat()), lng: round(ll.lng()) });
      }
      function onCancel() {
        end();
        p.setPosition(from);
      }
      endDrag = end;
      pinEl.addEventListener("pointermove", onMovePointer);
      pinEl.addEventListener("pointerup", onUp);
      pinEl.addEventListener("pointercancel", onCancel);
    });
    pinEl.addEventListener("click", (e) => e.stopPropagation());
    setReady(true);
    return () => {
      endDrag?.();
      unguard();
      p.setMap(null);
      maps.event.clearInstanceListeners(m);
      map.current = null;
      pin.current = null;
      setReady(false);
    };
  }, [maps, config.center.lat, config.center.lng, config.center.zoom, label, showHint]);

  useEffect(() => {
    const m = map.current;
    const p = pin.current;
    if (!ready || !m || !p) return;
    if (lat === null || lng === null) {
      p.setMap(null);
      return;
    }
    p.setPosition({ lat, lng });
    const first = !placed.current;
    placed.current = true;
    p.setMap(m);
    // The first pin brings the map to it, close in; later moves follow it only when it leaves the view.
    if (first || !m.getBounds()?.contains({ lat, lng })) {
      m.setCenter({ lat, lng });
      m.setZoom(Math.max(m.getZoom() ?? 0, 16));
    }
  }, [ready, lat, lng]);

  useEffect(() => map.current?.setMapTypeId(type), [type]);

  return (
    <div className="flex flex-col gap-1.5">
      <MapTypeControl value={type} onChange={setType} />
      <div className="relative z-0 overflow-hidden rounded-md">
        <section ref={box} aria-label={`Map: ${label}`} data-testid="pin-map" data-map-provider="google" data-map-type={type} className="ed-map relative z-0 h-70 w-full overflow-hidden rounded-md border border-line md:h-96" />
        <WheelHint visible={hint.visible} />
      </div>
      <p className="m-0 text-xs text-muted">{lat !== null ? "Drag the pin, or tap the map, to put it exactly on the spot." : "Tap the map to place the pin."}</p>
      <PinMoved moves={moves} />
    </div>
  );
}
