import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: vi.fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/admin/_admin/actions", () => ({ deleteStoredW9FilesAction: vi.fn() }));

const { mount } = await import("../ui/mini-render");
const { StoredW9Files } = await import("@/app/(app)/admin/w9/StoredW9Files");

const props = { count: 3, blocking: [], notDownloaded: 0, awaitingRemoval: 0 };

/** Stored W-9 files: the delete waits for a finished download, and the page says when deleted files still wait. */
describe("Stored W-9 files", () => {
  test("says a finished download is needed while any stored file is not in one", () => {
    const s = mount(StoredW9Files, { ...props, notDownloaded: 2 }, []);
    expect(s.text()).toContain("2 stored files are not in a finished download yet. Download all W-9s and let the download finish before you delete.");
    expect(s.text()).toContain("Download all W-9s");
    expect(s.has("Delete stored W-9 files")).toBe(true);
  });

  test("says nothing about downloading once every file is in a finished download", () => {
    const s = mount(StoredW9Files, props, []);
    expect(s.text()).not.toContain("not in a finished download");
    s.click("Delete stored W-9 files");
    const panel = s.elements().find((e) => typeof e.props.message === "string");
    expect(panel?.props.message).toBe("Delete 3 W-9 files from the server? They cannot be brought back. Keep the downloaded zip safe. The W-9 records stay on file.");
  });

  test("after a delete, counts the deleted files still waiting to be removed from storage, with nothing left to delete", () => {
    const s = mount(StoredW9Files, { ...props, count: 0, awaitingRemoval: 1 }, []);
    expect(s.text()).toContain("1 deleted W-9 file is still waiting to be removed from storage. Signal 90 tries again every 15 minutes. This note goes once every one is removed.");
    expect(s.text()).not.toContain("Download all W-9s");
    expect(s.has("Delete stored W-9 files")).toBe(false);
  });
});
