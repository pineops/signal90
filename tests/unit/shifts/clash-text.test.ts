import { describe, expect, it } from "vitest";
import { checkClashes, clashText } from "@/app/(app)/admin/shifts/clash-text";
import { agencyInstant } from "@/domain/time/agency-time";

const base = { jobId: "j1", number: 1042, title: "Stadium security", startAt: agencyInstant(2035, 3, 5, 17, 0), endAt: agencyInstant(2035, 3, 5, 23, 0) };

describe("clashText", () => {
  it("names the detail, when it is, the person's place and why it clashes", () => {
    expect(clashText({ ...base, status: "signed_up", reason: "shift" })).toBe("#1042 Stadium security, Mon, Mar 5, 5:00 to 11:00 PM. Signed up, during the new shift.");
  });

  it("says a backup place and the rest rule", () => {
    expect(clashText({ ...base, status: "backup", reason: "rest" })).toBe("#1042 Stadium security, Mon, Mar 5, 5:00 to 11:00 PM. On backup, too close before a shift for the rest rule.");
  });

  it("reads a clash that came through JSON, as the bulk review's plan does", () => {
    const clash = JSON.parse(JSON.stringify({ ...base, status: "signed_up", reason: "shift" }));
    expect(clashText(clash)).toBe("#1042 Stadium security, Mon, Mar 5, 5:00 to 11:00 PM. Signed up, during the new shift.");
  });
});

describe("checkClashes", () => {
  const clash = { ...base, status: "signed_up" as const, reason: "shift" as const };

  it("returns the clashes the lookup found", async () => {
    expect(await checkClashes(() => Promise.resolve([clash]))).toEqual({ clashes: [clash] });
  });

  it("turns a lookup that never got an answer into the connection message", async () => {
    expect(await checkClashes(() => Promise.reject(new TypeError("Failed to fetch")))).toEqual({ error: "That did not go through. Check your connection and try again." });
  });

  it("turns a server failure into the server message", async () => {
    const out = await checkClashes(() => Promise.reject(Object.assign(new Error("boom"), { digest: "123" })));
    expect(out).toEqual({ error: expect.stringContaining("Something went wrong on the server.") });
  });
});
