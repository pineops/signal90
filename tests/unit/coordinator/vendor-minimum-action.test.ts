import { beforeEach, describe, expect, test, vi } from "vitest";

/** The vendor form's minimum billable time is typed in hours; blank means the agency minimum. */
const createVendor = vi.fn(() => Promise.resolve({ id: "vendor-1" }));
const updateVendor = vi.fn(() => Promise.resolve({ id: "vendor-1" }));
vi.mock("@/app/(app)/_personnel/result", () => ({
  act: async (fn: (actor: unknown, tx: unknown) => Promise<unknown>) => {
    try {
      return await fn({ userId: "coord-1", role: "coordinator" }, {});
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  },
  actOutsideTx: vi.fn(),
}));
vi.mock("@/domain/vendors/vendors", async (importOriginal) => ({ ...(await importOriginal<object>()), createVendor, updateVendor }));

const { createVendorAction, updateVendorAction } = await import("@/app/(app)/coordinate/_coordinator/actions");

const wire = (minimumHours: string) => ({ name: "Alpha", typeId: "type-1", contactName: "", phone: "", billingEmails: "", rate: "", minimumHours, notes: "" });
const sent = (fn: typeof createVendor) => (fn.mock.calls.at(-1) as unknown as [unknown, unknown, ...unknown[]]).at(-1) as Record<string, unknown>;

beforeEach(() => vi.clearAllMocks());

describe("the vendor form's minimum billable time", () => {
  test("hours become minutes, and blank is the agency minimum", async () => {
    await createVendorAction(wire("4.5"));
    expect(sent(createVendor).minimumBillableMinutes).toBe(270);
    await createVendorAction(wire(" "));
    expect(sent(createVendor).minimumBillableMinutes).toBeNull();
    await updateVendorAction({ ...wire("0"), vendorId: "vendor-1" });
    expect(sent(updateVendor).minimumBillableMinutes).toBe(0);
    await updateVendorAction({ ...wire(""), vendorId: "vendor-1" });
    expect(sent(updateVendor).minimumBillableMinutes).toBeNull();
  });

  test("anything else is refused before it is saved", async () => {
    for (const bad of ["four", "-1", "4.555", "1e2"]) {
      const r = await createVendorAction(wire(bad));
      expect(r).toMatchObject({ ok: false, error: "Enter the minimum billable time in hours, such as 4 or 4.5, or leave it blank." });
    }
    expect(createVendor).not.toHaveBeenCalled();
  });
});
