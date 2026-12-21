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

describe("screenshot capture with a live session cookie", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** A fake site: answers `signedOut` without a cookie and `signedIn` with one, recording which requests carried one. */
  function site(signedOut: object, signedIn: object): boolean[] {
    const withCookie: boolean[] = [];
    vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
      const sent = Boolean((init?.headers as Record<string, string> | undefined)?.cookie);
      withCookie.push(sent);
      return Promise.resolve(new Response(JSON.stringify(sent ? signedIn : signedOut)));
    });
    return withCookie;
  }

  it("never sends the session to a staging site", async () => {
    found = Object.keys(PRACTICE_USER_EMAILS).length;
    const sent = site({ appEnv: "staging" }, { appEnv: "staging" });
    await expect(resolveAccess({ ...STAGING, CAPTURE_SESSION_COOKIE: "live" })).resolves.toMatchObject({ source: "staging" });
    expect(sent).toEqual([false]);
  });

  it("sends it over HTTPS to a live site and captures training", async () => {
    const sent = site({}, { appEnv: "production" });
    await expect(resolveAccess({ CAPTURE_BASE_URL: "https://live.example.test", CAPTURE_SESSION_COOKIE: "live" } as unknown as NodeJS.ProcessEnv)).resolves.toMatchObject({ source: "training" });
    expect(sent).toEqual([false, true]);
  });

  it("refuses plain HTTP to another computer before sending the session", async () => {
    const sent = site({}, { appEnv: "production" });
    await expect(resolveAccess({ CAPTURE_BASE_URL: "http://live.example.test", CAPTURE_SESSION_COOKIE: "live" } as unknown as NodeJS.ProcessEnv)).rejects.toBeInstanceOf(Refused);
    expect(sent).toEqual([false]);
  });
});

describe("screenshot capture fails closed", () => {
  afterEach(() => vi.unstubAllGlobals());
  const LIVE = { CAPTURE_BASE_URL: "https://live.example.test", CAPTURE_SESSION_COOKIE: "live" } as unknown as NodeJS.ProcessEnv;

  it("never sends the session when the signed-out health check cannot be read", async () => {
    for (const answer of [() => Promise.reject(new Error("timed out")), () => Promise.resolve(new Response("not json"))]) {
      let withCookie = 0;
      vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
        if ((init?.headers as Record<string, string> | undefined)?.cookie) withCookie++;
        return answer();
      });
      await expect(resolveAccess(LIVE)).rejects.toBeInstanceOf(Refused);
      expect(withCookie).toBe(0);
    }
  });

  it("checks the address even when the site says production signed out", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(JSON.stringify({ appEnv: "production" }))));
    await expect(resolveAccess({ ...LIVE, CAPTURE_BASE_URL: "http://live.example.test" })).rejects.toBeInstanceOf(Refused);
    await expect(resolveAccess(LIVE)).resolves.toMatchObject({ source: "training" });
  });
});
