import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ActionResult } from "@/app/(app)/_personnel/result";

// Nothing here clicks, so each form is drawn already open: its first useState is whether it is open.
let opened = false;
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return { ...actual, useState: (init: unknown) => (init === false && !opened ? ((opened = true), actual.useState(true)) : actual.useState(init)) };
});
let error: ActionResult | null = null;
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: vi.fn(), busy: false, error }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { CancelDetail, UndoNoShow } = await import("@/app/(app)/jobs/[id]/_manage/DetailActions");

beforeEach(() => {
  error = null;
});

const draw = (form: ReactElement) => {
  opened = false;
  return renderToStaticMarkup(form);
};

describe("a vendor manager's open Cancel detail form", () => {
  const NOTE = "This goes to the coordinators as a cancellation request. The detail stays on until they approve it.";
  const render = (asRequest: boolean) => draw(<CancelDetail jobId="j1" locked={false} latePayDefault={false} canRecordVendor={false} asRequest={asRequest} />);

  test("says first that the cancel is a request", () => {
    expect(render(true)).toContain(NOTE);
    expect(render(true)).not.toContain("Everyone on the detail is told.");
  });

  test("says nothing of a request when the cancel takes effect at once", () => {
    expect(render(false)).not.toContain(NOTE);
    expect(render(false)).toContain("Everyone on the detail is told.");
  });
});

describe("the open Undo no-show form", () => {
  const render = () => draw(<UndoNoShow assignmentId="a1" name="Pat Lee" />);

  test("asks only why at first", () => {
    const html = render();
    expect(html).toContain("Why undo the no-show for Pat Lee");
    expect(html).not.toContain("Undo anyway");
  });

  test("lists the broken rules in an alert and offers the override", () => {
    error = { ok: false, error: "One or more rules were not met.", checks: [{ check: "suspended", message: "Suspended until lifted" }] };
    const html = render();
    expect(html).toMatch(/role="alert".*Signing Pat Lee up again breaks these rules:.*Suspended until lifted/);
    expect(html).toContain("Undo anyway: I confirm overriding these rules");
    // The reason field comes with the tick.
    expect(html).not.toContain("Override reason");
  });

  test("a refusal without rules offers no override", () => {
    error = { ok: false, error: "This position is full now. Remove the person who holds the spot first." };
    expect(render()).not.toContain("Undo anyway");
  });
});
