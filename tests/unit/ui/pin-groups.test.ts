import { describe, expect, test } from "vitest";
import { GROUP_PX, groupMark, groupPins, splitView, type MapPin } from "@/ui/components/pin-groups";

const pin = (id: string, lat: number, lng: number): MapPin => ({ id, lat, lng, label: id, name: `Pin ${id}` });
const ids = (groups: ReturnType<typeof groupPins>) => groups.map((g) => g.pins.map((p) => p.id).join(""));

// Two gates about 200 m apart, a second detail at the first gate, and a town about 30 km away.
const pins = [pin("a", 29.37, -82.22), pin("b", 29.372, -82.22), pin("c", 29.37, -82.22), pin("d", 29.6, -82.4)];

describe("groupPins", () => {
  test("joins pins that are close on screen and breaks them up as the map zooms in", () => {
    expect(ids(groupPins(pins, 5))).toEqual(["abcd"]);
    expect(ids(groupPins(pins, 11))).toEqual(["abc", "d"]);
    expect(ids(groupPins(pins, 18))).toEqual(["ac", "b", "d"]);
  });

  test("keeps every pin once at every zoom, and no two marks within reach of each other", () => {
    const many = Array.from({ length: 200 }, (_, i) => pin(`p${i}`, 29 + ((i * 37) % 100) / 100, -82 - ((i * 61) % 100) / 100));
    for (let z = 3; z <= 19; z++) {
      const groups = groupPins(many, z);
      const ids = groups.flatMap((g) => g.pins.map((p) => p.id));
      expect(ids).toHaveLength(many.length);
      expect(new Set(ids)).toEqual(new Set(many.map((p) => p.id)));
      expect(groupPins(groups.map((g, i) => pin(String(i), g.lat, g.lng)), z)).toHaveLength(groups.length);
    }
    expect(GROUP_PX).toBeGreaterThanOrEqual(24);
  });
});

describe("splitView", () => {
  test("goes to the first zoom where the group breaks up, centered on it", () => {
    const [group] = groupPins(pins, 11);
    const to = splitView(group, 11)!;
    expect(groupPins(group.pins, to.zoom).length).toBeGreaterThan(1);
    expect(groupPins(group.pins, to.zoom - 1)).toHaveLength(1);
    expect(to.lat).toBeCloseTo(29.371);
  });

  test("is null for pins at one place, at any zoom", () => {
    const [same] = groupPins([pins[0], pins[2]], 5);
    for (const z of [0, 5, 18, 19, 21]) expect(splitView(same, z)).toBeNull();
  });
});

test("a mark is a dot with the pin's own name, or a number that says what choosing it does", () => {
  const [near, far] = groupPins(pins, 11);
  expect(groupMark(far, 11)).toEqual({ dot: '<span class="ed-dot"></span>', name: "Pin d" });
  expect(groupMark(near, 11)).toEqual({ dot: '<span class="ed-dot ed-dot-many">3</span>', name: "3 details close together. Zoom in" });
  expect(groupMark(groupPins([pins[0], pins[2]], 11)[0], 11).name).toBe("2 details at this place. List them");
});
