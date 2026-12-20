import { describe, expect, test } from "vitest";
import { pushEndpointAllowed } from "@/lib/push/endpoint";

describe("push subscription endpoints", () => {
  test("the browsers' push services are accepted", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QGx",
      "https://api.push.apple.com/3/device/abc",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://FCM.googleapis.com/fcm/send/abc",
    ]) {
      expect(pushEndpointAllowed(ok), ok).toBe(true);
    }
  });

  test("any other host, an IP address, plain http, another port or a user name is refused", () => {
    for (const bad of [
      "https://push.example.test/abc",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/abc",
      "https://notify.windows.com/abc",
      "https://xnotify.windows.com/abc",
      "https://127.0.0.1/abc",
      "https://10.0.0.5/abc",
      "https://172.16.5.10/abc",
      "https://[::1]/abc",
      "https://localhost/abc",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/fcm/send/abc",
      "https://user:pass@fcm.googleapis.com/fcm/send/abc",
      "not a url",
      "",
      undefined,
      42,
    ]) {
      expect(pushEndpointAllowed(bad), String(bad)).toBe(false);
    }
  });
});
