import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/admin/_admin/actions", () => ({ deleteStoredW9FilesAction: vi.fn() }));

const { mount } = await import("../ui/mini-render");
const { StoredW9Files } = await import("@/app/(app)/admin/w9/StoredW9Files");
const actions = await import("@/app/(app)/admin/_admin/actions");

const props = { count: 3, blocking: [], notDownloaded: 0, awaitingRemoval: 0, foundNone: 0 };

/** Stored W-9 files: the delete waits for a finished download, and the page says when deleted files still wait. */
describe("Stored W-9 files", () => {
  test("says a finished download is needed while any stored file is not in one", () => {
    const s = mount(StoredW9Files, { ...props, notDownloaded: 2 }, []);
    expect(s.text()).toContain("2 stored files are not in a finished download yet. Download all W-9s and let the download finish before you delete.");
    expect(s.text()).toContain("Download all W-9s");
    expect(s.has("Delete stored W-9 files")).toBe(true);
  });

  test("says plainly when the last download found none of the stored files in storage", () => {
    const s = mount(StoredW9Files, { ...props, notDownloaded: 3, foundNone: 3 }, []);
    expect(s.text()).toContain(
      "The last Download all W-9s found none of the 3 stored files in storage, so it does not count. Check the storage settings (the S3 bucket and endpoint, or the files folder) before you delete anything.",
    );
    expect(mount(StoredW9Files, { ...props, notDownloaded: 3 }, []).text()).not.toContain("found none");
  });

  test("says nothing about downloading once every file is in a finished download", () => {
    const s = mount(StoredW9Files, props, []);
    expect(s.text()).not.toContain("not in a finished download");
    s.click("Delete stored W-9 files");
    const panel = s.elements().find((e) => typeof e.props.message === "string");
    expect(panel?.props.message).toBe("Delete 3 W-9 files from the server? They cannot be brought back. Keep the downloaded zip safe. The W-9 records stay on file.");
  });

  test("the delete asks the person to say they opened the downloaded zip and checked it, and sends that", () => {
    const s = mount(StoredW9Files, props, ["ConfirmPanel"]);
    s.click("Delete stored W-9 files");
    expect(s.text()).toContain("I opened the downloaded zip and it holds the W-9 files.");
    const box = s.elements().find((e) => e.type === "input" && e.props.type === "checkbox");
    expect(box?.props.required).toBe(true);
    (box!.props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    s.redraw();
    s.submit();
    expect(actions.deleteStoredW9FilesAction).toHaveBeenCalledWith({ zipChecked: true });
  });

  test("after a delete, counts the deleted files still waiting to be removed from storage, with nothing left to delete", () => {
    const s = mount(StoredW9Files, { ...props, count: 0, awaitingRemoval: 1 }, []);
    expect(s.text()).toContain("1 deleted W-9 file is still waiting to be removed from storage. Signal 90 keeps trying, at least once a day. This note goes once every one is removed.");
    expect(s.text()).not.toContain("Download all W-9s");
    expect(s.has("Delete stored W-9 files")).toBe(false);
  });
});
