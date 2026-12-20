import { describe, expect, test } from "vitest";
import { describeUserAgent } from "@/lib/user-agent";

describe("user agent description", () => {
  test("names the browser, the system and the kind of device", () => {
    expect(describeUserAgent("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36")).toEqual({ browser: "Chrome", system: "Android", kind: "phone" });
    expect(describeUserAgent("Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0")).toEqual({ browser: "Firefox", system: "Android", kind: "phone" });
    expect(describeUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0")).toEqual({ browser: "Edge", system: "Windows", kind: "computer" });
    expect(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toEqual({ browser: "Safari", system: "iPhone", kind: "phone" });
    expect(describeUserAgent("Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1")).toEqual({ browser: "Chrome", system: "iPad", kind: "tablet" });
    expect(describeUserAgent("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")).toEqual({ browser: "Chrome", system: "Android", kind: "tablet" });
    expect(describeUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15")).toEqual({ browser: "Safari", system: "Mac", kind: "computer" });
  });

  test("an empty or unknown user agent reads as unknown", () => {
    for (const ua of [null, undefined, "", "curl/8.4"]) expect(describeUserAgent(ua)).toEqual({ browser: "Unknown browser", system: "Unknown system", kind: "computer" });
  });
});
