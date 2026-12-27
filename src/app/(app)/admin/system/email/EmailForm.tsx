"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { useFocusFirstInvalid } from "@/ui/forms/use-focus-invalid";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { Check, Switch } from "../../_admin/forms";
import { saveEmailAction, sendTestEmailAction, setEmailPausedAction, type EmailForm as Fields } from "../_system/actions";
import { PROVIDER_LABEL } from "../labels";

type Provider = keyof typeof PROVIDER_LABEL;
const REGION_HINT: Partial<Record<Provider, string>> = { ses: "Such as us-east-1.", mailgun: "US or EU." };

/** What the page knows about saved secrets: only whether they are set, never the value. */
export type SecretState = { passwordSet: boolean; apiKeySet: boolean; clientSecretSet: boolean };

function secretHint(set: boolean, name: string) {
  return set ? `${name} is set. Leave blank to keep it.` : `${name} is not set.`;
}

/** The saved password goes only to the server it was entered for, so a new host needs it typed again. */
function passwordHint(set: boolean, savedHost: string, host: string) {
  if (set && host.trim().toLowerCase() !== savedHost.trim().toLowerCase()) return "The host changed, so saving removes the saved password. Enter the new server's password, or leave it blank if it needs none.";
  return `${secretHint(set, "Password")}${set ? " Changing the host removes it." : ""}`;
}

/** Secrets are never sent to the page, so their fields start empty and are emptied again by a save. */
const NO_SECRETS = { password: "", apiKey: "", clientSecret: "", clearPassword: false, clearApiKey: false };

type Setter = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => void;

function MicrosoftFields({ v, set, errors, secretSet }: Readonly<{ v: Fields; set: Setter; errors: Record<string, string>; secretSet: boolean }>) {
  return (
    <fieldset className="m-0 flex flex-col gap-4 border-0 p-0">
      <legend className="mb-3 p-0 text-title font-semibold">Microsoft 365 app</legend>
      <p className="m-0 max-w-[70ch] text-muted">Your IT staff register Signal 90 as an app in Microsoft Entra, let it send from the From address, and give you these. The steps for them are in the self-hosting guide, Email through Microsoft 365.</p>
      <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
        <FormField label="Tenant ID" hint="Directory (tenant) ID in Microsoft Entra." error={errors.tenantId}>
          <Input value={v.tenantId} onChange={set("tenantId")} maxLength={253} autoComplete="off" spellCheck={false} />
        </FormField>
        <FormField label="Client ID" hint="Application (client) ID in Microsoft Entra." error={errors.clientId}>
          <Input value={v.clientId} onChange={set("clientId")} maxLength={100} autoComplete="off" spellCheck={false} />
        </FormField>
        <FormField label="Client secret" hint={`${secretHint(secretSet, "Client secret")} ${secretSet ? "Another tenant or client ID needs its own. " : ""}Enter the secret's value, not its ID.`} error={errors.clientSecret}>
          <Input type="password" value={v.clientSecret} onChange={set("clientSecret")} autoComplete="new-password" />
        </FormField>
        <FormField label="Secret expires" hint="Admins are reminded before this day. Change it with each new secret." error={errors.secretExpiresOn}>
          <Input type="date" value={v.secretExpiresOn} onChange={set("secretExpiresOn")} className="md:max-w-48" />
        </FormField>
      </div>
    </fieldset>
  );
}

export function EmailSettingsForm({ initial, secrets }: Readonly<{ initial: Omit<Fields, keyof typeof NO_SECRETS>; secrets: SecretState }>) {
  const [v, setV] = useState<Fields>({ ...initial, ...NO_SECRETS });
  const { run, busy, error } = useCoordAction();
  const errors = error && !error.ok ? (error.fields ?? {}) : {};
  const formRef = useFocusFirstInvalid(error);
  const set: Setter = (k) => (e) => setV({ ...v, [k]: e.target.value });
  const smtp = v.provider === "smtp";
  const microsoft = v.provider === "microsoft365";
  return (
    <form
      ref={formRef}
      noValidate
      aria-label="Email settings"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveEmailAction(v), () => setV((cur) => ({ ...cur, ...NO_SECRETS })));
      }}
    >
      <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
        <FormField label="Provider" error={errors.provider}>
          <Select value={v.provider} onChange={set("provider")}>
            {(Object.keys(PROVIDER_LABEL) as Provider[]).map((p) => (
              <option key={p} value={p}>
                {PROVIDER_LABEL[p]}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="From address" hint={microsoft ? "The mailbox your IT staff let the app send from." : "The address mail is sent from, such as noreply@your-county.example."} error={errors.from}>
          <Input value={v.from} onChange={set("from")} maxLength={320} autoComplete="off" />
        </FormField>
        <FormField label="Sender name" hint="The name people see on every email. Blank uses the agency name." error={errors.fromName}>
          <Input value={v.fromName ?? ""} onChange={set("fromName")} maxLength={100} autoComplete="off" />
        </FormField>
      </div>
      {microsoft ? <MicrosoftFields v={v} set={set} errors={errors} secretSet={secrets.clientSecretSet} /> : null}
      {smtp ? (
        <fieldset className="m-0 flex flex-col gap-4 border-0 p-0">
          <legend className="mb-3 p-0 text-title font-semibold">SMTP server</legend>
          <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
            <FormField label="Host" error={errors.host}>
              <Input value={v.host} onChange={set("host")} maxLength={253} autoComplete="off" spellCheck={false} />
            </FormField>
            <FormField label="Port" hint="Usually 587, or 465 with TLS from the start." error={errors.port}>
              <Input value={v.port} onChange={set("port")} inputMode="numeric" data-numeric className="md:max-w-48" />
            </FormField>
            <FormField label="Username" hint="Blank if the server needs no sign-in.">
              <Input value={v.user} onChange={set("user")} maxLength={320} autoComplete="off" spellCheck={false} />
            </FormField>
            <div className="flex flex-col gap-1">
              <FormField label="Password" hint={passwordHint(secrets.passwordSet, initial.host, v.host)}>
                <Input type="password" value={v.password} onChange={set("password")} autoComplete="new-password" disabled={v.clearPassword} />
              </FormField>
              {secrets.passwordSet ? <Check label="Remove the saved password" checked={v.clearPassword} onChange={(clearPassword) => setV({ ...v, clearPassword, password: "" })} /> : null}
            </div>
          </div>
          <Switch label="Use TLS from the start" hint="Turn on for port 465. Port 587 upgrades to TLS on its own." checked={v.secure} onChange={(secure) => setV({ ...v, secure })} />
        </fieldset>
      ) : null}
      {smtp || microsoft ? null : (
        <fieldset className="m-0 flex flex-col gap-4 border-0 p-0">
          <legend className="mb-3 p-0 text-title font-semibold">{PROVIDER_LABEL[v.provider as Provider] ?? "Provider"} account</legend>
          <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
            <div className="flex flex-col gap-1">
              <FormField label="API key" hint={`${secretHint(secrets.apiKeySet, "API key")}${v.provider === "ses" ? " Enter it as ACCESS_KEY_ID:SECRET_ACCESS_KEY. With no key saved, mail is sent with the server's AWS role." : ""}`}>
                <Input type="password" value={v.apiKey} onChange={set("apiKey")} autoComplete="new-password" disabled={v.clearApiKey} />
              </FormField>
              {secrets.apiKeySet ? <Check label="Remove the saved API key" checked={v.clearApiKey} onChange={(clearApiKey) => setV({ ...v, clearApiKey, apiKey: "" })} /> : null}
            </div>
            {REGION_HINT[v.provider as Provider] ? (
              <FormField label="Region" hint={REGION_HINT[v.provider as Provider]}>
                <Input value={v.region} onChange={set("region")} maxLength={40} autoComplete="off" />
              </FormField>
            ) : null}
          </div>
        </fieldset>
      )}
      <Button type="submit" busy={busy} className="w-full md:w-fit">
        Save email settings
      </Button>
    </form>
  );
}

export function TestEmail({ to }: Readonly<{ to: string }>) {
  const { run, busy } = useCoordAction();
  return (
    <Card>
      <CardTitle>Test email</CardTitle>
      <p className="m-0 max-w-[70ch] text-muted">Sends one message to {to} through the saved settings, right away. Save your changes first.</p>
      <Button variant="secondary" busy={busy} onClick={() => run(() => sendTestEmailAction(), undefined, { refresh: false })} className="w-full md:w-fit">
        Send test email
      </Button>
    </Card>
  );
}

/** Pause outgoing email (owner decision 2026-12-06): one switch for the whole agency. */
export function PauseEmail({ paused }: Readonly<{ paused: boolean }>) {
  const { run } = useCoordAction();
  return (
    <Card>
      <CardTitle>Pause outgoing email</CardTitle>
      <p className="m-0 max-w-[70ch] text-muted">
        Stops email for the whole agency, for example while the email server is being changed. Sign-in codes, invites and password resets still go out, so everyone can sign in. Alerts and other messages are kept in the Outbox instead of sent, and are not sent later. Invoices are not emailed: each fails with the reason and can be sent again once email is back on. Push notifications are not affected.
      </p>
      <Switch label="Pause outgoing email" checked={paused} onChange={(v) => run(() => setEmailPausedAction(v))} />
    </Card>
  );
}
