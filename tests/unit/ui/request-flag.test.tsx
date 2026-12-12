import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

const SENT = "Flag request sent. Your Profile shows the answer once a coordinator decides.";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/use-action", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useAction: () => ({ run: vi.fn(), busy: false, result: { ok: true, message: SENT }, clear: vi.fn() }),
}));

const { RequestFlag } = await import("@/app/(app)/profile/forms");

/**
 * Once the request is sent the Profile redraws with the flag Requested: the same RequestFlag stays in its row without
 * its button, so the confirmation stays on screen.
 */
describe("Request a flag on Profile", () => {
  test("while it can be requested, the button and the confirmation show", () => {
    const html = renderToStaticMarkup(<RequestFlag qualificationId="q-1" name="Marine patrol" requestable />);
    expect(html).toContain("Request Marine patrol");
    expect(html).toContain(SENT);
  });

  test("once requested, the button goes and the confirmation stays", () => {
    const html = renderToStaticMarkup(<RequestFlag qualificationId="q-1" name="Marine patrol" requestable={false} />);
    expect(html).not.toContain("Request Marine patrol");
    expect(html).toContain(SENT);
  });
});
