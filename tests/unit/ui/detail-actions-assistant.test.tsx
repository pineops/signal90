import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { OpsPlanAdd, RosterRowActions } = await import("@/app/(app)/jobs/[id]/_manage/DetailActions");

describe("the ops plan upload on Manage", () => {
  test("someone who may add a plan as agreed gets both buttons and the approval note", () => {
    const html = renderToStaticMarkup(<OpsPlanAdd jobId="j1" again={false} agree />);
    expect(html).toContain("Submit for review");
    expect(html).toContain("Add as agreed");
    expect(html).toContain("Approval note");
  });

  test("an Incident Commander who may not add as agreed gets Submit for review alone", () => {
    const html = renderToStaticMarkup(<OpsPlanAdd jobId="j1" again={false} agree={false} />);
    expect(html).toContain("Submit for review");
    expect(html).not.toContain("Add as agreed");
    expect(html).not.toContain("Approval note");
  });
});

describe("No-show on a started detail's roster", () => {
  const row = { assignmentId: "a1", jobId: "j1", userId: "u1", name: "Pat Lee", status: "signed_up", started: true, canNameIc: false };

  test("shows on someone else's row", () => {
    expect(renderToStaticMarkup(<RosterRowActions {...row} />)).toContain("No-show");
  });

  test("is not offered on the viewer's own row", () => {
    expect(renderToStaticMarkup(<RosterRowActions {...row} own />)).not.toContain("No-show");
  });
});
