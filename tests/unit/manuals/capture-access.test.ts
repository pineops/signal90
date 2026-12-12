import { afterEach, describe, expect, it, vi } from "vitest";
import { PRACTICE_USER_EMAILS } from "@/domain/training/mode";

/** How many practice accounts the fake staging database says it holds. */
let found = 0;
vi.mock("pg", () => ({
  Client: class {
    connect() {
      return Promise.resolve();
    }
    query() {
      return Promise.resolve({ rows: [{ n: found }] });
    }
    end() {
      return Promise.resolve();
    }
  },
}));

const { Refused, resolveAccess } = await import("../../../scripts/capture/browser");

const STAGING = { CAPTURE_BASE_URL: "http://staging.test", CAPTURE_DATABASE_URL: "postgres://x/y", BETTER_AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv;

describe("screenshot capture against staging", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stagingSite() {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ appEnv: "staging" }))));
  }

  it("captures when every practice account is there, the assistant coordinator's included", async () => {
    stagingSite();
    found = Object.keys(PRACTICE_USER_EMAILS).length;
    await expect(resolveAccess(STAGING)).resolves.toMatchObject({ source: "staging" });
  });

  it("refuses when a practice account is missing", async () => {
    stagingSite();
    found = Object.keys(PRACTICE_USER_EMAILS).length - 1;
    await expect(resolveAccess(STAGING)).rejects.toBeInstanceOf(Refused);
  });
});
