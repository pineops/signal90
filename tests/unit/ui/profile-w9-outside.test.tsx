import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/profile/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { ProfileW9 } = await import("@/app/(app)/profile/W9Card");

type W9 = Parameters<typeof ProfileW9>[0]["w9"];
type Latest = NonNullable<W9["latest"]>;

const row = (o: Partial<Latest> = {}): Latest => ({
  id: "w9-1",
  userId: "u-1",
  fileId: null,
  source: "received",
  uploadedAt: new Date("2026-03-02T15:00:00Z"),
  current: true,
  status: "approved",
  uploadedBy: "c-1",
  reviewedBy: "c-1",
  reviewedAt: new Date("2026-03-02T15:00:00Z"),
  rejectReason: null,
  signedOn: "2026-03-01",
  formRevision: null,
  grandfathered: false,
  createdAt: new Date("2026-03-02T15:00:00Z"),
  updatedAt: new Date("2026-03-02T15:00:00Z"),
  fileDeleted: false,
  ...o,
});

const unlocked = { locked: false, message: "" };
/** The markup's text, tags left out. */
const text = (html: string) =>
  html
    .split("<")
    .map((part) => part.slice(part.indexOf(">") + 1))
    .join("");

describe("Profile W-9 while the agency keeps W-9s outside Signal 90", () => {
  test("says where to send the W-9 and that it is not on file, with no upload box", () => {
    const html = renderToStaticMarkup(<ProfileW9 mode="outside" email="w9@example.test" w9={{ latest: null, approved: null, requests: [], lock: { locked: true, message: "Your W-9 is not on file. Send it to w9@example.test" } }} />);
    expect(text(html)).toContain("Send your W-9 to w9@example.test. Your coordinator records it when it arrives.");
    expect(text(html)).toContain("Not on file");
    expect(text(html)).toContain("Your W-9 is not on file. Send it to w9@example.test.");
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain("Upload W-9");
  });

  test("a W-9 recorded as received shows as on file with its signed date, and nothing to view", () => {
    const html = renderToStaticMarkup(<ProfileW9 mode="outside" email="w9@example.test" w9={{ latest: row(), approved: { ...row(), hasFile: false }, requests: [], lock: unlocked }} />);
    expect(text(html)).toContain("On file, signed Mar 1, 2026");
    expect(text(html)).not.toContain("Not on file");
    expect(html).not.toContain("View W-9");
    expect(html).not.toContain('type="file"');
  });

  test("a removed record shows its reason", () => {
    const removed = row({ status: "rejected", rejectReason: "Wrong person" });
    const html = renderToStaticMarkup(<ProfileW9 mode="outside" email="w9@example.test" w9={{ latest: removed, approved: null, requests: [], lock: unlocked }} />);
    expect(text(html)).toContain("Your W-9 record was removed: Wrong person.");
    expect(text(html)).toContain("Not on file");
  });

  test("uploaded in Signal 90, a removed received record says it was removed, not that a W-9 was not approved", () => {
    const removed = row({ status: "rejected", rejectReason: "Wrong person" });
    const html = text(renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={{ latest: removed, approved: null, requests: [], lock: unlocked }} />));
    expect(html).toContain("Your W-9 record was removed: Wrong person. Upload your W-9 below.");
    expect(html).not.toContain("Not approved");
    const rejected = row({ source: "uploaded", fileId: "f-1", status: "rejected", rejectReason: "Line 2 missing" });
    expect(text(renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={{ latest: rejected, approved: null, requests: [], lock: unlocked }} />))).toContain(
      "Not approved: Line 2 missing. Upload a corrected W-9 below.",
    );
  });

  test("uploaded in Signal 90: the upload box is there; Off: no W-9 section", () => {
    const w9 = { latest: null, approved: null, requests: [], lock: unlocked };
    expect(renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={w9} />)).toContain('type="file"');
    expect(renderToStaticMarkup(<ProfileW9 mode="off" email="" w9={w9} />)).toBe("");
  });

  test("uploaded in Signal 90, a received or deleted-file W-9 has nothing to view or download", () => {
    for (const latest of [row(), row({ source: "uploaded", fileId: "f-1", fileDeleted: true })]) {
      const html = renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={{ latest, approved: { ...latest, hasFile: false }, requests: [], lock: unlocked }} />);
      expect(html).not.toContain("View W-9");
      expect(html).not.toContain('href="/api/v1/me/w9"');
      // It still counts for sign-ups, but cannot go with an invoice: the deputy is told how to attach one.
      expect(text(html)).toContain("Signal 90 has no copy of this W-9, so it cannot go with an invoice. Upload a new one below to attach it.");
    }
    const stored = row({ source: "uploaded", fileId: "f-1" });
    const html = renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={{ latest: stored, approved: { ...stored, hasFile: true }, requests: [], lock: unlocked }} />);
    expect(html).toContain("View W-9");
    expect(text(html)).not.toContain("has no copy");
    // While a new upload waits for review, the line about uploading one is left out.
    const pending = row({ source: "uploaded", fileId: "f-2", status: "pending", signedOn: null });
    const waiting = renderToStaticMarkup(<ProfileW9 mode="uploaded" email="" w9={{ latest: pending, approved: { ...row(), hasFile: false }, requests: [], lock: unlocked }} />);
    expect(text(waiting)).not.toContain("has no copy");
  });
});
