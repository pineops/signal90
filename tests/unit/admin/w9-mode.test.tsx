import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { W9HistoryRow } from "@/domain/w9/w9";

vi.mock("@/app/(app)/admin/_admin/actions", () => ({}));
vi.mock("@/app/(app)/profile/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
// Earlier W-9s sit in a disclosure that renders its content only while open: drawn open here.
vi.mock("@/ui/components/Disclosure", () => ({ Disclosure: ({ children }: { children: React.ReactNode }) => children }));

const { W9Mode } = await import("@/app/(app)/admin/w9/W9Mode");
const { W9Card } = await import("@/app/(app)/admin/users/W9Card");
const { W9_MODE_UPLOADED_WARNING } = await import("@/domain/w9/email-warning");
const { ReceivedList } = await import("@/app/(app)/admin/w9/ReceivedList");
const { RequestForm } = await import("@/app/(app)/admin/w9/RequestForm");

const at = new Date("2026-03-02T15:00:00Z");
const row = (o: Partial<W9HistoryRow> = {}): W9HistoryRow => ({
  id: "w9-1",
  userId: "u-1",
  fileId: "f-1",
  source: "uploaded",
  uploadedAt: at,
  current: true,
  status: "approved",
  uploadedBy: "u-1",
  reviewedBy: "c-1",
  reviewedAt: at,
  rejectReason: null,
  signedOn: "2026-03-01",
  formRevision: null,
  grandfathered: false,
  createdAt: at,
  updatedAt: at,
  uploadedByName: null,
  reviewedByName: "Casey Oakes",
  fileDeleted: false,
  ...o,
});
const user = { id: "u-1", name: "Jordan Example", active: true };
const card = (mode: "uploaded" | "outside", history: W9HistoryRow[]) => renderToStaticMarkup(<W9Card user={user} history={history} today="2026-12-07" mode={mode} />);
/** The radio input whose label text is `label`. */
const radio = (html: string, label: string) => html.split("<label").find((l) => l.split("</label>")[0].includes(label))?.match(/<input[^>]*>/)?.[0] ?? "";

describe("the W-9 choice on the W-9 page", () => {
  test("offers Off, Uploaded in Signal 90 and Kept outside Signal 90, with the stored one chosen", () => {
    const html = renderToStaticMarkup(<W9Mode mode="outside" email="w9@example.test" />);
    expect(radio(html, "Off")).toContain('type="radio"');
    expect(radio(html, "Off")).not.toContain("checked");
    expect(radio(html, "Uploaded in Signal 90")).not.toContain("checked");
    expect(radio(html, "Kept outside Signal 90")).toContain("checked");
    expect(html).toContain("Where people send their W-9");
    expect(html).toMatch(/<input[^>]*type="email"[^>]*value="w9@example.test"/);
  });

  test("a choice is saved with Save choice, apart from Save address, so moving through the options saves nothing", () => {
    const html = renderToStaticMarkup(<W9Mode mode="uploaded" email="" />);
    const forms = html.split("<form").slice(1);
    expect(forms).toHaveLength(2);
    expect(forms[0]).toContain('type="radio"');
    expect(forms[0]).toMatch(/<button[^>]*type="submit"[^>]*>Save choice<\/button>/);
    expect(forms[1]).toContain('type="email"');
    expect(forms[1]).toContain("Save address");
    expect(html).not.toContain("Not saved yet");
  });
});

describe("the W-9 emailing warning on the W-9 page", () => {
  // Markup escapes apostrophes.
  const warning = W9_MODE_UPLOADED_WARNING.replaceAll("'", "&#x27;");

  test("the Uploaded option always carries it, picked or not", () => {
    for (const mode of ["off", "uploaded", "outside"] as const) {
      const html = renderToStaticMarkup(<W9Mode mode={mode} email="" />);
      expect(html.split(warning)).toHaveLength(2);
      expect(html).toContain("cannot be recalled or deleted from here");
    }
  });

  test("Off and Kept outside do not carry it", () => {
    const html = renderToStaticMarkup(<W9Mode mode="uploaded" email="" />);
    const option = (title: string) => html.split("<label").find((l) => l.split("</label>")[0].includes(title)) ?? "";
    const off = option("Off");
    const outside = option("Kept outside Signal 90");
    expect(off).not.toContain("emails their tax information");
    expect(outside).not.toContain("emails their tax information");
  });
});

describe("a person's W-9 card", () => {
  test("kept outside: W-9 received with a signed date that starts today and cannot be later, and no upload", () => {
    const html = card("outside", []);
    expect(html).toContain("W-9 received");
    expect(html).toMatch(/<input[^>]*type="date"[^>]*value="2026-12-07"/);
    expect(html).toMatch(/<input[^>]*type="date"[^>]*max="2026-12-07"/);
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain("Upload W-9");
  });

  test("uploaded in Signal 90: the upload, and no W-9 received", () => {
    const html = card("uploaded", []);
    expect(html).toContain('type="file"');
    expect(html).not.toContain("W-9 received");
  });

  test("a current received record says who recorded it, has Remove and nothing to view", () => {
    const html = card("outside", [row({ source: "received", fileId: null, uploadedByName: "Casey Oakes" })]);
    expect(html).toContain("Recorded as received by Casey Oakes");
    expect(html).toContain("Remove record");
    expect(html).not.toContain("View W-9");
    expect(html).not.toContain("Download");
  });

  test("an uploaded W-9 has no Remove record, and a removed received record has none either", () => {
    expect(card("outside", [row()])).not.toContain("Remove record");
    const removed = card("outside", [row({ source: "received", fileId: null, status: "rejected", rejectReason: "Wrong person" })]);
    expect(removed).not.toContain("Remove record");
    expect(removed).toContain("Record removed: Wrong person");
  });

  test("a W-9 whose file was deleted shows File deleted in place of View, current or earlier", () => {
    const deleted = row({ fileDeleted: true });
    const latest = card("outside", [deleted]);
    expect(latest).toContain("File deleted");
    expect(latest).not.toContain("View W-9");
    expect(latest).not.toContain("Download");
    const earlier = card("outside", [row({ id: "w9-2", source: "received", fileId: null, uploadedByName: "Casey Oakes" }), row({ current: false, fileDeleted: true })]);
    expect(earlier).toContain("File deleted");
    expect(earlier).not.toContain("View this W-9");
  });
});

describe("a request's people while W-9s are kept outside", () => {
  const people = [
    { userId: "u-1", name: "Jordan Example", status: "missing" as const },
    { userId: "u-2", name: "Riley Sample", status: "done" as const },
  ];

  test("each person not yet on file has a Received checkbox; done people show On file and none", () => {
    const html = renderToStaticMarkup(<ReceivedList requestId="r-1" people={people} today="2026-12-07" />);
    const item = (name: string) => html.split("<li").find((li) => li.includes(name)) ?? "";
    expect(item("Jordan Example")).toContain('type="checkbox"');
    expect(item("Riley Sample")).not.toContain('type="checkbox"');
    expect(item("Riley Sample")).toContain("On file");
    expect(html).toMatch(/<input[^>]*type="date"[^>]*value="2026-12-07"/);
    expect(html).toContain("Record received");
  });
});

describe("the due date's hint on Ask for a new W-9", () => {
  const form = (outside: boolean) => renderToStaticMarkup(<RequestForm ranks={[]} flags={[]} people={[]} tomorrow="2026-12-08" initialPerson="" outside={outside} />);

  test("kept outside, sign-ups lock until the new W-9 is on file, never approved", () => {
    expect(form(true)).toContain("After this date, sign-ups lock until their new W-9 is on file.");
    expect(form(true)).not.toContain("approved");
  });

  test("uploaded in Signal 90, until it is approved", () => {
    expect(form(false)).toContain("After this date, sign-ups lock until their new W-9 is approved.");
  });
});

describe("the Reason hint when rejecting a W-9", () => {
  test("says what the person is told in each mode", async () => {
    const { rejectHint } = await import("@/app/(app)/admin/users/W9Review");
    expect(rejectHint("Jordan Example", "uploaded")).toBe("Jordan Example sees this with a link to upload a new W-9.");
    expect(rejectHint("Jordan Example", "outside")).toBe("Jordan Example sees this with the address to send a new W-9 to.");
    expect(rejectHint("Jordan Example", "off")).toBe("Jordan Example sees this.");
  });
});

describe("the Use W-9s setting's hint", () => {
  test("says a W-9 on file is needed and that the W-9 page chooses how W-9s are kept", async () => {
    const { GROUPS } = await import("@/app/(app)/admin/_admin/settings-groups");
    const groups: Array<{ fields: ReadonlyArray<{ key: string; hint?: string }> }> = Object.values(GROUPS);
    const hint = groups.flatMap((g) => g.fields).find((f) => f.key === "w9Enabled")?.hint;
    expect(hint).toBe("Deputies need a W-9 on file to sign up. Off hides W-9s everywhere; stored W-9s are kept. How W-9s are kept is chosen below or on the W-9 page.");
  });
});
