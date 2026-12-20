import { afterEach, describe, expect, test, vi } from "vitest";
import { clearSignOutPending, finishPendingSignOut, markSignOutPending, PENDING_SIGN_OUT_KEY, postSignOut, signOutPending } from "@/ui/shell/pending-sign-out";

function fakeStorage() {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  });
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  return map;
}

describe("a sign-out that could not reach the server", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("is remembered on the device until it is finished", () => {
    const map = fakeStorage();
    expect(signOutPending()).toBe(false);
    expect(markSignOutPending()).toBe(true);
    expect(map.get(PENDING_SIGN_OUT_KEY)).toMatch(/\S/);
    expect(signOutPending()).toBe(true);
    clearSignOutPending();
    expect(signOutPending()).toBe(false);
  });

  test("a browser that cannot store it reports so, so the button can say the sign-out failed", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("blocked");
      },
    });
    vi.stubGlobal("window", { dispatchEvent: vi.fn() });
    expect(markSignOutPending()).toBe(false);
  });

  test("the server ending the session is done; no connection, a server error or too many requests is offline; any other refusal is refused", async () => {
    const reply = (status: number | null) => vi.stubGlobal("fetch", vi.fn(() => (status === null ? Promise.reject(new TypeError("offline")) : Promise.resolve({ ok: status < 400, status }))));
    reply(200);
    expect(await postSignOut()).toBe("done");
    reply(null);
    expect(await postSignOut()).toBe("offline");
    reply(502);
    expect(await postSignOut()).toBe("offline");
    reply(429);
    expect(await postSignOut()).toBe("offline");
    reply(403);
    expect(await postSignOut()).toBe("refused");
  });
});

describe("a sign-out request on a weak signal", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("gives up after 10 seconds and counts as offline", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))),
    );
    const outcome = postSignOut();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await outcome).toBe("offline");
  });
});

describe("finishing a pending sign-out", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("does nothing once another tab finished it, so it never signs out a new sign-in", async () => {
    fakeStorage();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await finishPendingSignOut()).toBe("idle");
    expect(fetch).not.toHaveBeenCalled();
  });

  test("sends one request at a time, and clears the pending mark when the server answers", async () => {
    const map = fakeStorage();
    markSignOutPending();
    let answer!: (r: { ok: boolean; status: number }) => void;
    const fetch = vi.fn(() => new Promise((resolve) => (answer = resolve)));
    vi.stubGlobal("fetch", fetch);
    const first = finishPendingSignOut();
    const second = finishPendingSignOut();
    expect(fetch).toHaveBeenCalledTimes(1);
    answer({ ok: true, status: 200 });
    expect(await first).toBe("done");
    expect(await second).toBe("done");
    expect(map.has(PENDING_SIGN_OUT_KEY)).toBe(false);
  });

  test("an answer to an older sign-out never clears a newer one made while it was on its way", async () => {
    const map = fakeStorage();
    markSignOutPending();
    let answer!: (r: { ok: boolean; status: number }) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => (answer = resolve))));
    const older = finishPendingSignOut();
    // Meanwhile another tab finished that one, the person signed in again, and a new sign-out is pending.
    map.delete(PENDING_SIGN_OUT_KEY);
    markSignOutPending();
    const newer = map.get(PENDING_SIGN_OUT_KEY);
    answer({ ok: true, status: 200 });
    // The cover is told a newer sign-out is still pending, so it stays and keeps trying.
    expect(await older).toBe("superseded");
    expect(map.get(PENDING_SIGN_OUT_KEY)).toBe(newer);
  });

  test("a refusal clears the mark too, so the device is not covered for good", async () => {
    const map = fakeStorage();
    markSignOutPending();
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve({ ok: false, status: 403 })));
    expect(await finishPendingSignOut()).toBe("refused");
    expect(map.has(PENDING_SIGN_OUT_KEY)).toBe(false);
  });
});
