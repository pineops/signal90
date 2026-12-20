import { pushStateFrom, type PushState } from "./push-state";

type Result = { ok: true; message?: string } | { ok: false; error: string };

/** How long signing out waits for the server to forget this device's push subscription. */
const CLEANUP_WAIT_MS = 3_000;

/** The server actions behind the push switch, passed in by the app (the shell never imports app code). */
export type PushActions = {
  subscribe: (subscription: PushSubscriptionJSON) => Promise<Result>;
  unsubscribe: (endpoint: string) => Promise<Result>;
};

const hasPush = () => "serviceWorker" in navigator && "PushManager" in globalThis && "Notification" in globalThis;

/** This browser's push subscription, if it has one. */
async function browserSubscription(): Promise<PushSubscription | null> {
  if (!hasPush()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

/** The endpoint of this browser's push subscription, or null. */
export async function currentPushEndpoint(): Promise<string | null> {
  return (await browserSubscription().catch(() => null))?.endpoint ?? null;
}

/**
 * This device's push state. On only when the browser's subscription is one the server holds for this person
 * (`known`): a subscription left from an earlier sign-in, or one removed from another device, reads as off.
 */
export async function readPushState(known: readonly string[]): Promise<PushState> {
  const supported = hasPush();
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  const endpoint = supported ? await currentPushEndpoint() : null;
  return pushStateFrom({
    supported,
    standalone,
    ios: /iPhone|iPad|iPod/.test(navigator.userAgent),
    permission: supported ? Notification.permission : null,
    subscribed: endpoint !== null && known.includes(endpoint),
  });
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replaceAll("-", "+").replaceAll("_", "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.codePointAt(i)!;
  return out;
}

/** Asks for permission, subscribes this browser and saves it for the person. Throws with a message to show. */
export async function turnPushOn(vapidKey: string, actions: PushActions): Promise<void> {
  if (!hasPush()) throw new Error("This browser does not support push alerts. On iPhone, add Signal 90 to your Home Screen first.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications are blocked for this site. Allow them in your browser settings.");
  const reg = await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidKey) }));
  const r = await actions.subscribe(sub.toJSON());
  if (!r.ok) throw new Error(r.error);
}

/** Removes this device's subscription on the server, then in the browser. Throws with a message to show. */
export async function turnPushOff(actions: PushActions): Promise<void> {
  const sub = await browserSubscription();
  if (!sub) return;
  const r = await actions.unsubscribe(sub.endpoint);
  if (!r.ok) throw new Error(r.error);
  await sub.unsubscribe();
}

/**
 * Before signing out: push goes off on this device, so a shared or handed-back device stops showing the person's
 * alerts. Never throws; the browser subscription goes even when the server could not be told (a dead endpoint is
 * removed at the next send). Without `actions` (training, where the server would act as the demo user) only the
 * browser subscription goes.
 */
export async function dropPushHere(actions?: Pick<PushActions, "unsubscribe">): Promise<void> {
  try {
    const sub = await browserSubscription();
    if (!sub) return;
    // A slow server never holds up signing out: after 3 seconds the browser subscription goes anyway.
    if (actions) await withinCleanupWait(actions.unsubscribe(sub.endpoint));
    // Nor does a browser that cannot reach its push service.
    await withinCleanupWait(sub.unsubscribe());
  } catch {
    // Signing out matters more than the clean-up.
  }
}

/** Waits for `work` at most CLEANUP_WAIT_MS; a failure counts as done. */
function withinCleanupWait(work: Promise<unknown>): Promise<unknown> {
  return Promise.race([work.catch(() => null), new Promise((resolve) => setTimeout(resolve, CLEANUP_WAIT_MS))]);
}
