import { afterEach, describe, expect, test, vi } from "vitest";
import { dropPushHere } from "@/ui/shell/push-device";

/** A browser with one push subscription, as far as push-device reads it. */
function fakeBrowser() {
  const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/here", unsubscribe: vi.fn(() => Promise.resolve(true)) };
  vi.stubGlobal("navigator", { userAgent: "test", serviceWorker: { getRegistration: () => Promise.resolve({ pushManager: { getSubscription: () => Promise.resolve(sub) } }) } });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { permission: "granted" });
  return sub;
}

describe("push off before signing out", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("tells the server, then drops the browser subscription", async () => {
    const sub = fakeBrowser();
    const unsubscribe = vi.fn(() => Promise.resolve({ ok: true as const }));
    await dropPushHere({ unsubscribe });
    expect(unsubscribe).toHaveBeenCalledWith("https://fcm.googleapis.com/fcm/send/here");
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  test("a server that cannot be reached never stops the sign-out, and the browser subscription still goes", async () => {
    const sub = fakeBrowser();
    await expect(dropPushHere({ unsubscribe: vi.fn(() => Promise.reject(new Error("offline"))) })).resolves.toBeUndefined();
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  test("in training (no actions) only the browser subscription goes; the server is not asked as the demo user", async () => {
    const sub = fakeBrowser();
    await expect(dropPushHere()).resolves.toBeUndefined();
    expect(sub.unsubscribe).toHaveBeenCalled();
  });

  test("a browser without push has nothing to clean up", async () => {
    vi.stubGlobal("navigator", { userAgent: "test" });
    const unsubscribe = vi.fn();
    await expect(dropPushHere({ unsubscribe })).resolves.toBeUndefined();
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});

describe("push off before signing out, when the server is slow", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("a browser unsubscribe that never settles is given up on after 3 seconds too", async () => {
    vi.useFakeTimers();
    const sub = fakeBrowser();
    sub.unsubscribe.mockImplementation(() => new Promise<boolean>(() => {}));
    let done = false;
    const pending = dropPushHere().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(3_100);
    await pending;
    expect(done).toBe(true);
  });

  test("gives up after 3 seconds, so sign-out never hangs, and still drops the browser subscription", async () => {
    vi.useFakeTimers();
    const sub = fakeBrowser();
    let done = false;
    const pending = dropPushHere({ unsubscribe: vi.fn(() => new Promise<never>(() => {})) }).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await pending;
    expect(done).toBe(true);
    expect(sub.unsubscribe).toHaveBeenCalled();
  });
});
