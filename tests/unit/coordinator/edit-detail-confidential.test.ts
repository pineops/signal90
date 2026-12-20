import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DetailWire } from "@/app/(app)/coordinate/_coordinator/detail-input";

/**
 * The detail editor's save never carries Confidential: it has its own control, and set here it would apply after
 * the save's content alert went out. The action runs with a stand-in session and a stand-in updateJob.
 */
const updateJob = vi.fn(() => Promise.resolve([{ id: "job-1" }]));
vi.mock("@/app/(app)/_personnel/result", () => ({
  act: (fn: (actor: unknown, tx: unknown) => Promise<unknown>) => fn({ userId: "coord-1", role: "coordinator" }, {}),
  actOutsideTx: vi.fn(),
}));
vi.mock("@/domain/jobs/jobs", async (importOriginal) => ({ ...(await importOriginal<object>()), updateJob }));

const { editDetailAction, updateDetailAction } = await import("@/app/(app)/coordinate/_coordinator/actions");

const wire = (o: Partial<DetailWire> = {}): DetailWire => ({
  vendorId: "vendor-1",
  locationId: "",
  typeId: "type-1",
  title: "Traffic control",
  description: "New route",
  notes: "",
  startTime: "08:00",
  endTime: "12:00",
  rate: "50.00",
  positions: [{ positionTypeId: "pos-1", count: 1 }],
  opsPlanRequired: false,
  contactName: "",
  contactPhone: "",
  held: false,
  flex: null,
  safetyNotes: "",
  safetyAddresses: [],
  ...o,
});

const sentPatch = () => (updateJob.mock.calls.at(-1) as unknown as [unknown, unknown, string, Record<string, unknown>])[3];

beforeEach(() => updateJob.mockClear());

describe("saving the detail editor", () => {
  test("drops Confidential and its reason from a one-detail save", async () => {
    const r = await updateDetailAction({ jobId: "job-1", detail: wire({ confidential: true, confidentialReason: "VIP" }), date: "2035-07-04", scope: "one" });
    expect(r.ok).toBe(true);
    expect(updateJob).toHaveBeenCalledTimes(1);
    expect(sentPatch()).not.toHaveProperty("confidential");
    expect(sentPatch()).not.toHaveProperty("confidentialReason");
    expect(sentPatch()).toMatchObject({ description: "New route" });
  });

  test("drops it from the detail page's one-detail edit too", async () => {
    await editDetailAction({ jobId: "job-1", detail: wire({ confidential: true, confidentialReason: "VIP" }), date: "2035-07-04", scope: "one" });
    expect(sentPatch()).not.toHaveProperty("confidential");
    expect(sentPatch()).not.toHaveProperty("confidentialReason");
  });
});
