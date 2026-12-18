import { describe, expect, test, vi } from "vitest";
import { reportAccess } from "@/app/api/v1/reports/parse";
import { errorResponse } from "@/lib/api/handler";
import { downloadError } from "@/app/(app)/coordinate/reports/download";
import { ForbiddenError, ValidationError } from "@/domain/errors";

describe("a failed report export says why", () => {
  test("the export route turns a domain error into a JSON message with its status", async () => {
    const tooBig = errorResponse(new ValidationError("This report covers more than 50,000 records. Narrow the date range or add filters."));
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({ error: { code: "validation", message: "This report covers more than 50,000 records. Narrow the date range or add filters." } });
    const refused = await reportAccess(Promise.reject(new ForbiddenError())).catch((e: unknown) => e);
    const forbidden = errorResponse(refused);
    expect(forbidden.status).toBe(403);
    expect((await forbidden.json()).error.message).toBe("Only coordinators and admins can run reports.");
  });

  test("an unexpected error answers a plain 500 and is logged without its values", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const cause = Object.assign(new Error("connection lost"), { code: "08006" });
      const res = errorResponse(new Error("Failed query: select 1 where email = $1\nparams: pat@example.test", { cause }), { route: "GET /jobs/{id}" });
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: { code: "internal", message: "Something went wrong. Try again." } });
      expect(log.mock.calls).toEqual([["GET /jobs/{id} failed:", "Error: Failed query: select 1 where email = $1; caused by Error [08006]: connection lost"]]);
    } finally {
      log.mockRestore();
    }
  });

  test("Next's own control-flow errors pass through", () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/login;307;" });
    expect(() => errorResponse(redirect)).toThrow("NEXT_REDIRECT");
  });

  test("the page reads the message, or says the download failed", async () => {
    expect(await downloadError(Response.json({ error: { code: "validation", message: "Choose a start date." } }, { status: 400 }))).toBe("Choose a start date.");
    expect(await downloadError(new Response("<html>oops</html>", { status: 500 }))).toBe("The download did not work. Try again.");
  });
});
