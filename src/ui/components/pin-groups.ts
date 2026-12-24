/** A pin on a map: `name` is what a screen reader says, `label` the words drawn on a labeled pin. */
export type MapPin = { id: string; lat: number; lng: number; label: string; name: string; tone?: "pay" | "safety" | "plain" };

/** Pins drawn as one mark at a zoom level: a dot for one pin, a numbered circle for more. It sits on its first pin. */
export type PinGroup = { lat: number; lng: number; pins: MapPin[] };

/** Marks closer than this many screen pixels are joined. Also the size of a mark's tap area, so two never overlap much. */
export const GROUP_PX = 44;
/** The closest zoom both map providers have tiles for. Pins still joined here count as one place. */
const MAX_ZOOM = 19;

/** A point in screen pixels at a zoom level (Web Mercator, which OpenStreetMap and Google both use). */
function pixels(lat: number, lng: number, zoom: number): { x: number; y: number } {
  const size = 256 * 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}

/** The pins as they are drawn at a zoom level: each joins the first group within reach, else starts its own. */
export function groupPins(pins: readonly MapPin[], zoom: number): PinGroup[] {
  const groups: Array<PinGroup & { x: number; y: number }> = [];
  for (const p of pins) {
    const at = pixels(p.lat, p.lng, zoom);
    const near = groups.find((g) => Math.hypot(g.x - at.x, g.y - at.y) < GROUP_PX);
    if (near) near.pins.push(p);
    else groups.push({ ...at, lat: p.lat, lng: p.lng, pins: [p] });
  }
  return groups.map(({ lat, lng, pins: members }) => ({ lat, lng, pins: members }));
}

/** Where choosing a group zooms to: the first closer zoom at which it breaks up, or null when its pins share one place. */
export function splitView(group: PinGroup, zoom: number): { lat: number; lng: number; zoom: number } | null {
  for (let z = Math.floor(zoom) + 1; z <= MAX_ZOOM; z++) {
    if (groupPins(group.pins, z).length === 1) continue;
    const lats = group.pins.map((p) => p.lat);
    const lngs = group.pins.map((p) => p.lng);
    return { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lng: (Math.min(...lngs) + Math.max(...lngs)) / 2, zoom: z };
  }
  return null;
}

/** A group's mark: its markup and its spoken name, which says what choosing it does. */
export function groupMark(group: PinGroup, zoom: number): { dot: string; name: string } {
  const n = group.pins.length;
  if (n === 1) return { dot: '<span class="ed-dot"></span>', name: group.pins[0].name };
  const does = splitView(group, zoom) ? "details close together. Zoom in" : "details at this place. List them";
  return { dot: `<span class="ed-dot ed-dot-many">${n}</span>`, name: `${n} ${does}` };
}

/** Runs `choose` when Enter or Space is pressed on a mark, as a button does. */
export function chooseByKey(el: HTMLElement, choose: () => void): void {
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    choose();
  });
}

/** One mark on the map, as its provider drew it. */
type DrawnMark = { focused: () => boolean; focus: () => void; remove: () => void };

/**
 * The marks of a map that groups its pins, for either provider: `draw` replaces them for the zoom the map is at now.
 * Choosing a dot, or a number whose pins share one place, calls `select`; any other number calls `zoomTo`.
 */
export function groupedMarks(o: {
  pins: readonly MapPin[];
  zoom: () => number;
  add: (group: PinGroup, mark: { dot: string; name: string }, choose: () => void) => DrawnMark;
  zoomTo: (view: { lat: number; lng: number; zoom: number }) => void;
  select: (ids: string[]) => void;
}): { draw: () => void; clear: () => void } {
  let drawn: Array<{ mark: DrawnMark; ids: string[] }> = [];
  const clear = () => {
    for (const d of drawn) d.mark.remove();
    drawn = [];
  };
  const add = (group: PinGroup, zoom: number) => {
    const ids = group.pins.map((p) => p.id);
    const choose = () => {
      const view = splitView(group, zoom);
      if (view) o.zoomTo(view);
      else o.select(ids);
    };
    return { ids, mark: o.add(group, groupMark(group, zoom), choose) };
  };
  const draw = () => {
    // A mark that had the focus gives it to the mark its first pin is in now.
    const focused = drawn.find((d) => d.mark.focused())?.ids[0];
    clear();
    const zoom = o.zoom();
    drawn = groupPins(o.pins, zoom).map((group) => add(group, zoom));
    if (focused !== undefined) drawn.find((d) => d.ids.includes(focused))?.mark.focus();
  };
  return { draw, clear };
}
