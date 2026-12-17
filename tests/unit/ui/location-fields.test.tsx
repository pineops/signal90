import { describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";

vi.mock("react", async () => {
  const m = await (await import("./mini-render")).reactMock();
  // The detail form's other hooks, as plain calls: no render is ever deferred here.
  const more = { useMemo: (f: () => unknown) => f(), useCallback: (f: unknown) => f, useTransition: () => [false, (f: () => unknown) => void f()] };
  return { ...m, ...more, default: { ...m.default, ...more } };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({ createDetailsAction: vi.fn(), suggestPlanAction: vi.fn() }));

const { mount, textOf } = await import("./mini-render");
const { LocationFields } = await import("@/app/(app)/coordinate/_coordinator/LocationFields");
const { DetailForm } = await import("@/app/(app)/jobs/new/DetailForm");
type Value = Parameters<typeof LocationFields>[0]["value"];
type El = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };

const locations = [{ id: "l1", vendorId: "v1", name: "North Field", address: "100 Example Rd" }];
const typeName = (e: El) => (typeof e.type === "function" ? e.type.name : String(e.type));
/** The control inside the FormField labelled `label`, or undefined when that field is not drawn. */
const control = (els: El[], label: string) => els.find((e) => typeName(e) === "FormField" && e.props.label === label)?.props.children as El | undefined;
const options = (select: El) => (select.props.children as ReactNode[]).flat().filter(Boolean).map((o) => textOf(o as ReactNode));

function draw(value: Value, vendorId = "v1") {
  const onChange = vi.fn();
  const view = mount(LocationFields, { vendorId, locations, value, onChange }, []);
  return { onChange, els: view.elements() as El[] };
}

describe("Location on the detail forms", () => {
  test("the select lists the vendor's locations and ends with Add a new location", () => {
    const select = control(draw({ locationId: "", newLocation: null }).els, "Location")!;
    expect(options(select)).toEqual(["No set location", "North Field, 100 Example Rd", "Add a new location"]);
  });

  test("choosing Add a new location starts an empty new location", () => {
    const { els, onChange } = draw({ locationId: "l1", newLocation: null });
    expect(control(els, "Location name")).toBeUndefined();
    (control(els, "Location")!.props.onChange as (e: unknown) => void)({ target: { value: "new" } });
    expect(onChange).toHaveBeenCalledWith({ locationId: "", newLocation: { name: "", address: "" } });
  });

  test("a new location shows a required Location name and the address field with the map pin", () => {
    const { els } = draw({ locationId: "", newLocation: { name: "", address: "" } });
    expect(control(els, "Location")!.props.value).toBe("new");
    const name = control(els, "Location name")!;
    expect(name.props).toMatchObject({ required: true, maxLength: 200 });
    const address = els.find((e) => typeName(e) === "AddressField");
    expect(address?.props).toMatchObject({ label: "Address", pin: true });
  });

  test("the note that a new location is saved to the vendor is the Location name's hint, so the input names it", () => {
    const { els } = draw({ locationId: "", newLocation: { name: "", address: "" } });
    const field = els.find((e) => typeName(e) === "FormField" && e.props.label === "Location name")!;
    // FormField links its hint to the control with aria-describedby.
    expect(field.props.hint).toBe("Saved to the vendor's locations for future details.");
    expect(els.filter((e) => e.type === "p" && textOf(e as unknown as ReactNode).includes("Saved to the vendor"))).toEqual([]);
  });

  test("typing the name keeps the rest of the new location", () => {
    const { els, onChange } = draw({ locationId: "", newLocation: { name: "", address: "5 Example Rd", pin: null } });
    (control(els, "Location name")!.props.onChange as (e: unknown) => void)({ target: { value: "Back Lot" } });
    expect(onChange).toHaveBeenCalledWith({ locationId: "", newLocation: { name: "Back Lot", address: "5 Example Rd", pin: null } });
  });

  test("the address field's pin goes on the wire as the vendor profile sends it", () => {
    const { els, onChange } = draw({ locationId: "", newLocation: { name: "Back Lot", address: "" } });
    const field = els.find((e) => typeName(e) === "AddressField")!;
    (field.props.onChange as (v: unknown) => void)({ address: "5 Example Rd", lat: 40.1, lng: -75.2, pin: "manual", state: "verified" });
    expect(onChange).toHaveBeenLastCalledWith({ locationId: "", newLocation: { name: "Back Lot", address: "5 Example Rd", pin: { lat: 40.1, lng: -75.2, source: "manual" } } });
  });

  test("with no vendor chosen the select is off", () => {
    expect(control(draw({ locationId: "", newLocation: null }, "").els, "Location")!.props.disabled).toBe(true);
  });
});

describe("Location on New detail", () => {
  const formOptions = {
    vendors: [
      { id: "v1", name: "Example Vendor", notes: null, paymentHold: false, defaultRateCents: 7000, minimumBillableMinutes: null },
      { id: "v2", name: "Sample Vendor", notes: null, paymentHold: false, defaultRateCents: 7000, minimumBillableMinutes: null },
    ],
    locations,
    contacts: [],
    types: [{ id: "t1", name: "Traffic" }],
    positionTypes: [{ id: "p1", name: "Deputy", rateDifferentialCents: 0 }],
    defaultPositionTypeId: "p1",
    agencyDefaultRateCents: 7000,
    minimumBillableMinutes: 0,
    hourRoundingMinutes: 15,
    releaseByMonth: {},
    rateRange: null,
    canApproveRate: false,
  };
  const initial = {
    vendorId: "v1",
    locationId: "",
    newLocation: { name: "Back Lot", address: "" },
    typeId: "t1",
    title: "",
    description: "",
    notes: "",
    startTime: "17:00",
    endTime: "21:00",
    rate: "",
    positions: [{ positionTypeId: "p1", count: 1 }],
    opsPlanRequired: false,
    contactName: "",
    contactPhone: "",
    newContact: null,
    held: false,
    flex: null,
    safetyNotes: "",
    safetyAddresses: [],
  };

  test("changing the vendor clears a half-entered new location", () => {
    const view = mount(DetailForm as (p: unknown) => ReactNode, { options: formOptions, initial, today: "2036-04-01" }, ["LocationFields"]);
    expect(control(view.elements() as El[], "Location name")).toBeDefined();
    (control(view.elements() as El[], "Vendor")!.props.onChange as (e: unknown) => void)({ target: { value: "v2" } });
    view.redraw();
    const els = view.elements() as El[];
    expect(control(els, "Location name")).toBeUndefined();
    expect(control(els, "Location")!.props.value).toBe("");
  });
});
