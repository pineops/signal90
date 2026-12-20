/** What the push switch shows for this device. */
export type PushState = "on" | "off" | "blocked" | "install" | "unsupported";

/**
 * From what the browser reports: an iPhone outside a Home Screen install has no push until it is installed; a
 * denied notification permission is blocked until the person allows it in the browser.
 */
export function pushStateFrom(d: { supported: boolean; standalone: boolean; ios: boolean; permission: NotificationPermission | null; subscribed: boolean }): PushState {
  if (!d.supported) return d.ios && !d.standalone ? "install" : "unsupported";
  if (d.permission === "denied") return "blocked";
  return d.subscribed ? "on" : "off";
}
