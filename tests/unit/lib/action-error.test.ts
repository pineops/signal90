import { describe, expect, test } from "vitest";
import { failedCallMessage } from "@/lib/action-error";

describe("failedCallMessage", () => {
  test("a server error (it carries a digest) says the server failed, and to check whether it saved before trying again", () => {
    const e = Object.assign(new Error("Failed query"), { digest: "714782079" });
    expect(failedCallMessage(e)).toBe("Something went wrong on the server. Reload the page to see whether it saved before you try again, and tell an admin if it keeps happening.");
  });

  test("a failed request (no digest) points at the connection", () => {
    expect(failedCallMessage(new TypeError("Failed to fetch"))).toBe("That did not go through. Check your connection and try again.");
    expect(failedCallMessage(null)).toBe("That did not go through. Check your connection and try again.");
  });
});
