"use server";

import { forbidden } from "next/navigation";
import type { Tx } from "@/db/client";
import { requestContext, runInRequest, withTx } from "@/ui/shell/request";
import type { Actor } from "@/domain/actor";
import { ValidationError } from "@/domain/errors";
import { liftIpBlock } from "@/domain/auth/ip-block";
import { addTrustedAddress, removeTrustedAddress } from "@/domain/auth/trusted-address";
import { microsoftProblems } from "@/domain/settings/microsoft-email";
import { agencySettingsSchema, getSettings, getSettingsLocked, smtpHostChanged, updateSettings, type AgencySettings } from "@/domain/settings/settings";
import { sendTestEmail } from "@/domain/settings/test-email";
import { invalidFieldsMessage } from "@/ui/forms/invalid-fields";
import { act, actOutsideTx, type ActionResult } from "../../../_personnel/result";
import { GROUPS, type GroupValues } from "../../_admin/settings-groups";
import { saveGroup } from "../../_admin/settings-save";

/** Server actions for the System screens. Anyone but an admin gets HTTP 403 before anything runs. */

async function systemAct(fn: (actor: Actor, tx: Tx) => Promise<ActionResult | void>, inTx = true): Promise<ActionResult> {
  const ctx = await requestContext();
  if (!ctx) return { ok: false, error: "Your session ended. Sign in again." };
  if (ctx.actor.role !== "admin") forbidden();
  // Without a transaction, `tx` is never used (the service opens its own short ones).
  return runInRequest(ctx, () => (inTx ? act(fn) : actOutsideTx((a) => fn(a, undefined as never))));
}

/** Same shape as the Management settings save (slug, values), so the shared form can call it. */
export async function saveSecurityGroupAction(slug: string, values: GroupValues): Promise<ActionResult> {
  return systemAct((actor, tx) => {
    if (slug !== "security") throw new ValidationError("Unknown settings group.");
    return saveGroup(actor, tx, GROUPS.security, values);
  });
}

/** The map tile address and attribution, on the Map page. Admins only: they decide what every map loads and shows. */
export async function saveMapTilesAction(slug: string, values: GroupValues): Promise<ActionResult> {
  return systemAct((actor, tx) => {
    if (slug !== "map-tiles") throw new ValidationError("Unknown settings group.");
    return saveGroup(actor, tx, GROUPS["map-tiles"], values);
  });
}

/** The agency time zone, on the Agency profile page. Admins only: it moves every agency-time rule and date. */
export async function saveTimeZoneAction(slug: string, values: GroupValues): Promise<ActionResult> {
  return systemAct((actor, tx) => {
    if (slug !== "time-zone") throw new ValidationError("Unknown settings group.");
    return saveGroup(actor, tx, GROUPS["time-zone"], values);
  });
}

/** Lifts a block on a client address early (Blocked addresses). Live mode only: blocks apply to live sign-ins. Audited. */
export async function liftIpBlockAction(id: string): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    if ((await requestContext())?.mode !== "live") return { ok: false, error: "Blocked addresses apply to live sign-ins. Leave training to lift a block." };
    const row = await liftIpBlock(actor, tx, id);
    return { ok: true, message: `${row.address} can sign in again.` };
  });
}

const TRUSTED_TRAINING = "Trusted addresses apply to live sign-ins. Leave training to change them.";

/** Trusts an office address or range for the sign-in block (Blocked addresses). Admins, live mode only. Audited. */
export async function addTrustedAddressAction(input: { address: string; label: string }): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    if ((await requestContext())?.mode !== "live") return { ok: false, error: TRUSTED_TRAINING };
    const row = await addTrustedAddress(actor, tx, input);
    return { ok: true, message: `${row.network} (${row.label}) is trusted. The sign-in block skips it.` };
  });
}

/** Stops trusting an office address (Blocked addresses). Admins, live mode only. Audited. */
export async function removeTrustedAddressAction(id: string): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    if ((await requestContext())?.mode !== "live") return { ok: false, error: TRUSTED_TRAINING };
    const row = await removeTrustedAddress(actor, tx, id);
    return { ok: true, message: `${row.network} (${row.label}) is no longer trusted.` };
  });
}

export type SignInCodes = { coordinator: boolean; assistant_coordinator: boolean; personnel: boolean; vendor: boolean };

/** "Require emailed sign-in codes" per role. Admins are not in the form: they always need a code. Audited. */
export async function saveSignInCodesAction(codes: SignInCodes): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    const { coordinator, assistant_coordinator, personnel, vendor } = codes;
    if (![coordinator, assistant_coordinator, personnel, vendor].every((v) => typeof v === "boolean")) throw new ValidationError("Send each switch as on or off.");
    await updateSettings(actor, tx, { security: { signInCodes: { coordinator, assistant_coordinator, personnel, vendor } } });
    return { ok: true, message: "Sign-in codes saved. The change applies at each person's next sign-in." };
  });
}

const PROVIDERS = agencySettingsSchema.shape.email.shape.provider.options;
export type EmailForm = {
  provider: string;
  from: string;
  /** Blank uses the agency name. */
  fromName?: string;
  host: string;
  port: string;
  secure: boolean;
  user: string;
  /** Blank keeps the saved secret, unless the host changed (then the saved password is removed). */
  password: string;
  clearPassword: boolean;
  apiKey: string;
  clearApiKey: boolean;
  region: string;
  tenantId: string;
  clientId: string;
  /** Blank keeps the saved secret. */
  clientSecret: string;
  /** YYYY-MM-DD. */
  secretExpiresOn: string;
};

/** A write-only secret's patch: cleared, replaced when something was typed, or left out (kept) when empty. */
function secretPatch<K extends string>(key: K, clear: boolean, typed: string): Partial<Record<K, string>> {
  if (clear) return { [key]: "" } as Record<K, string>;
  return typed ? ({ [key]: typed } as Record<K, string>) : {};
}

/** The Email form's field labels, in form order, for the refused-save message. */
const EMAIL_LABELS = { provider: "Provider", from: "From address", fromName: "Sender name", host: "Host", port: "Port", tenantId: "Tenant ID", clientId: "Client ID", clientSecret: "Client secret", secretExpiresOn: "Secret expires" } as const;

/**
 * The typed Microsoft 365 app: what is wrong with it, by field, and its patch. Another provider's save leaves the
 * saved app as it was. A saved secret belongs to the app it was entered for, so other IDs need their own.
 */
function microsoftApp(f: EmailForm, saved: AgencySettings["email"]["microsoft"]) {
  if (f.provider !== "microsoft365") return { problems: {}, patch: {} };
  const app = { tenantId: f.tenantId.trim(), clientId: f.clientId.trim(), secretExpiresOn: f.secretExpiresOn };
  const clientSecret = f.clientSecret.trim();
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const secretSaved = !!saved.clientSecretEnc && same(app.tenantId, saved.tenantId) && same(app.clientId, saved.clientId);
  return { problems: microsoftProblems({ ...app, clientSecret }, secretSaved), patch: { microsoft: { ...app, ...secretPatch("clientSecret", false, clientSecret) } } };
}

/** Saves the email provider. Secrets are write-only: a blank field keeps what is saved; the screen never gets them back. */
export async function saveEmailAction(f: EmailForm): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    const fields: Record<string, string> = {};
    if (!(PROVIDERS as readonly string[]).includes(f.provider)) fields.provider = "Choose a provider.";
    const port = Number(f.port);
    if (f.provider === "smtp") {
      if (!/^\d+$/.test(f.port.trim()) || port < 1 || port > 65535) fields.port = "Enter a port from 1 to 65535.";
      if (!f.host.trim()) fields.host = "Enter the email server's host name.";
    }
    if (f.from.trim() && !/^[^<>]*<[^<>\s@]+@[^<>\s@]+>\s*$|^[^\s@<>]+@[^\s@<>]+$/.test(f.from.trim())) fields.from = "Enter an address, such as Signal 90 <noreply@your-county.example>.";
    if (!f.from.trim()) fields.from = "Enter the address mail is sent from.";
    if ((f.fromName ?? "").trim().length > 100 || /["<>]/.test(f.fromName ?? "")) fields.fromName = "Enter a name of 100 characters or fewer, without quotes or angle brackets.";
    // Locked, so the saved secrets are checked against what another admin is saving at the same moment.
    const current = (await getSettingsLocked(tx)).email;
    const app = microsoftApp(f, current.microsoft);
    Object.assign(fields, app.problems);
    if (Object.keys(fields).length) return { ok: false, error: invalidFieldsMessage(Object.entries(EMAIL_LABELS).filter(([k]) => k in fields).map(([, l]) => l)), fields };
    // A new host never gets the old server's password: the save removes it unless a new one is typed.
    const dropped = !f.clearPassword && !f.password && !!current.smtp.passwordEnc && smtpHostChanged(current.smtp.host, f.host);
    await updateSettings(actor, tx, {
      email: {
        provider: f.provider as (typeof PROVIDERS)[number],
        from: f.from.trim(),
        fromName: (f.fromName ?? "").trim(),
        region: f.region.trim(),
        smtp: {
          host: f.host.trim(),
          port: f.provider === "smtp" ? port : current.smtp.port,
          secure: f.secure,
          user: f.user.trim(),
          ...secretPatch("password", f.clearPassword, f.password),
        },
        ...secretPatch("apiKey", f.clearApiKey, f.apiKey.trim()),
        ...app.patch,
      },
    });
    return { ok: true, message: dropped ?"Email settings saved. The host changed, so the saved password was removed." : "Email settings saved." };
  });
}

/** Pauses or resumes outgoing email (owner decision 2026-12-06). Audited with the other settings changes. */
export async function setEmailPausedAction(paused: boolean): Promise<ActionResult> {
  return systemAct(async (actor, tx) => {
    await updateSettings(actor, tx, { email: { paused } });
    return {
      ok: true,
      message: paused ? "Outgoing email is paused. Sign-in email still goes out." : "Outgoing email is back on. Email kept in the Outbox while paused was not sent.",
    };
  });
}

export async function sendTestEmailAction(): Promise<ActionResult> {
  return systemAct(async (actor) => {
    const to = await sendTestEmail(actor, withTx);
    return { ok: true, message: `Test email sent to ${to}.` };
  }, false);
}

export type MapProviderForm = { provider: string; browserKey: string; serverKey: string; clearServerKey: boolean };

/**
 * Saves the map provider (admins only, audited). The Google keys are write-only, as the email password is: a blank
 * field keeps the saved key. Google needs a browser key; without one it is refused rather than saved half done.
 */
export async function saveMapProviderAction(f: MapProviderForm): Promise<ActionResult> {
  return systemAct(async (actor, tx): Promise<ActionResult> => {
    if (f.provider !== "osm" && f.provider !== "google") return { ok: false, error: "Choose OpenStreetMap or Google.", fields: { provider: "Choose a provider." } };
    const current = (await getSettings(tx)).mapProvider;
    if (f.provider === "google" && !f.browserKey.trim() && !current.browserKeyEnc) {
      return { ok: false, error: "Enter the browser key to use Google. Nothing was saved.", fields: { browserKey: "Enter the browser key." } };
    }
    await updateSettings(actor, tx, {
      mapProvider: {
        provider: f.provider,
        ...secretPatch("browserKey", false, f.browserKey.trim()),
        ...secretPatch("serverKey", f.clearServerKey, f.serverKey.trim()),
      },
    });
    return { ok: true, message: f.provider === "google" ? "Map settings saved. Maps and address checks use Google." : "Map settings saved. Maps and address checks use OpenStreetMap." };
  });
}

