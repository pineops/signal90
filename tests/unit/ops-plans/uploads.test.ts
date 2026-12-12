import { describe, expect, test } from "vitest";
import type { Actor, Role } from "@/domain/actor";
import { opsPlanUploads } from "@/domain/ops-plans/ops-plans";

const actor = (role: Role, userId: string): Actor => ({ userId, role, rankId: "rank-1", vendorId: null });

/** The upload controls follow submitOpsPlan and addAgreedOpsPlan: agreed needs opsPlan.manage, review needs it or being the IC. */
describe("opsPlanUploads", () => {
  test("coordinators and admins may submit for review and add as agreed, IC or not", () => {
    expect(opsPlanUploads(actor("coordinator", "c1"), null)).toEqual({ submit: true, agree: true });
    expect(opsPlanUploads(actor("admin", "a1"), "p9")).toEqual({ submit: true, agree: true });
  });

  test("an assistant coordinator submits for review only as the detail's Incident Commander, and never adds as agreed", () => {
    expect(opsPlanUploads(actor("assistant_coordinator", "s1"), "s1")).toEqual({ submit: true, agree: false });
    expect(opsPlanUploads(actor("assistant_coordinator", "s1"), "p9")).toEqual({ submit: false, agree: false });
    expect(opsPlanUploads(actor("assistant_coordinator", "s1"), null)).toEqual({ submit: false, agree: false });
  });
});
