import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { proxy } from "@/proxy";

/**
 * A null character in an address is refused at the door with 400: the database cannot store or compare one, so a
 * search for it was a server error on the page (ZAP scan 2026-12-05). Pages and API routes alike.
 */
describe("null characters in an address", () => {
  const status = (url: string) => proxy(new NextRequest(url)).status;

  test("a page or API address holding one is refused with 400", () => {
    expect(status("http://localhost/jobs?q=%00")).toBe(400);
    expect(status("http://localhost/coordinate/ops-plans?q=a%00b&year=2026")).toBe(400);
    expect(status("http://localhost/api/v1/jobs?q=%00")).toBe(400);
    expect(status("http://localhost/jobs/%00")).toBe(400);
  });

  test("ordinary addresses go through", () => {
    expect(status("http://localhost/jobs?q=parade%20100%25")).toBe(200);
    expect(status("http://localhost/api/v1/jobs?q=00")).toBe(200);
  });
});
