"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { CardTitle } from "@/ui/components/Card";
import { FormField, Input } from "@/ui/components/FormField";
import { useFocusFirstInvalid } from "@/ui/forms/use-focus-invalid";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { Check } from "../../_admin/forms";
import { saveMapProviderAction, type MapProviderForm as Fields } from "../../system/_system/actions";

const keyHint = (set: boolean, name: string, more: string) => (set ? name + " is set. Leave blank to keep it. " : name + " is not set. ") + more;

/**
 * The map provider, for admins: OpenStreetMap or Google, as radio rows, and the Google keys (write-only: the page only
 * says whether each is set). Maps and address checks switch together.
 */
export function MapProviderForm({ initial, browserKeySet, serverKeySet }: Readonly<{ initial: "osm" | "google"; browserKeySet: boolean; serverKeySet: boolean }>) {
  const [v, setV] = useState<Fields>({ provider: initial, browserKey: "", serverKey: "", clearServerKey: false });
  const { run, busy, error } = useCoordAction();
  const errors = error && !error.ok ? (error.fields ?? {}) : {};
  const formRef = useFocusFirstInvalid(error);
  const option = (value: "osm" | "google", title: string, text: string) => (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-line p-3 has-checked:border-2 has-checked:border-accent">
      <input type="radio" name="map-provider" value={value} checked={v.provider === value} onChange={() => setV({ ...v, provider: value })} className="mt-0.5 size-4.5 shrink-0 accent-accent" />
      <span className="flex flex-col gap-0.5 font-semibold">
        {title}
        <span className="text-sm font-normal text-muted">{text}</span>
      </span>
    </label>
  );
  return (
    <form
      ref={formRef}
      noValidate
      aria-label="Map provider"
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveMapProviderAction(v), () => setV((cur) => ({ ...cur, browserKey: "", serverKey: "", clearServerKey: false })));
      }}
    >
      <CardTitle>Map provider</CardTitle>
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-sm text-muted">Maps and address checks always use the same provider.</legend>
        {option("osm", "OpenStreetMap", "Free, no key. The tile address and attribution below apply.")}
        {option("google", "Google", "Google maps with Street, Satellite and Hybrid, Google address checks and suggestions as people type. Needs a Google Cloud billing account and keys.")}
      </fieldset>
      {v.provider === "google" ? (
        <div className="grid gap-x-5 gap-y-4 md:grid-cols-2">
          <FormField label="Browser key" hint={keyHint(browserKeySet, "The browser key", "For the Maps JavaScript API and Places API. Restrict it to this site's address.")} error={errors.browserKey}>
            <Input type="password" value={v.browserKey} onChange={(e) => setV({ ...v, browserKey: e.target.value })} autoComplete="off" spellCheck={false} />
          </FormField>
          <div className="flex flex-col gap-1">
            <FormField label="Server key" hint={keyHint(serverKeySet, "The server key", "For the Geocoding API, restricted to this server's IP address. Google address checks need it: Google refuses a browser key restricted to this site's address for them, and checks then use OpenStreetMap.")}>
              <Input type="password" value={v.serverKey} onChange={(e) => setV({ ...v, serverKey: e.target.value })} autoComplete="off" spellCheck={false} disabled={v.clearServerKey} />
            </FormField>
            {serverKeySet ? <Check label="Remove the saved server key" checked={v.clearServerKey} onChange={(clearServerKey) => setV({ ...v, clearServerKey, serverKey: "" })} /> : null}
          </div>
        </div>
      ) : null}
      <p className="m-0 max-w-[70ch] text-xs text-muted">
        With Google, the addresses people check and the maps they open go to Google. Keys are stored encrypted; the browser key reaches only the signed-in app, which needs it to draw maps. See the operations guide for key restrictions and a budget cap.
      </p>
      <Button type="submit" busy={busy} className="w-fit">
        Save map provider
      </Button>
    </form>
  );
}
