import { beforeEach, describe, expect, test, vi } from "vitest";

/** The vendor form sets the vendor type, which it requires (owner answer 2026-12-10). */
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

const wire = (typeId: string) => ({ name: "Alpha", contactName: "", phone: "", billingEmails: "", rate: "", minimumHours: "", notes: "", typeId });
const sent = (fn: typeof createVendor) => (fn.mock.calls.at(-1) as unknown as [unknown, unknown, ...unknown[]]).at(-1) as Record<string, unknown>;

beforeEach(() => vi.clearAllMocks());

describe("the vendor form's vendor type", () => {
  test("adding a vendor saves the type picked and refuses none", async () => {
    await createVendorAction(wire("type-church"));
    expect(sent(createVendor).typeId).toBe("type-church");
    expect(await createVendorAction(wire(""))).toEqual({ ok: false, error: "Choose a vendor type." });
    // A call that leaves the field out (an old page still open) gets the same message, not a server error.
    expect(await createVendorAction({ ...wire(""), typeId: undefined } as unknown as ReturnType<typeof wire>)).toEqual({ ok: false, error: "Choose a vendor type." });
    expect(createVendor).toHaveBeenCalledTimes(1);
  });

  test("saving a vendor edit changes the type and refuses none", async () => {
    await updateVendorAction({ ...wire("type-school"), vendorId: "vendor-1" });
    expect(sent(updateVendor).typeId).toBe("type-school");
    expect(await updateVendorAction({ ...wire(" "), vendorId: "vendor-1" })).toEqual({ ok: false, error: "Choose a vendor type." });
    expect(updateVendor).toHaveBeenCalledTimes(1);
  });
});
