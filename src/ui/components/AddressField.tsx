"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { addressDecision, withUnit } from "@/lib/address-match";
import { Button } from "./Button";
import { Chip } from "./Chip";
import { Input, TextArea } from "./FormField";
import { GooglePinPicker, useGoogleMaps } from "./GoogleMap";
import type { GoogleMaps, GSuggestion } from "./google-maps";
import { MapFallbackNotice, useMapConfig, type MapConfig } from "./MapConfig";
import { addressSaveBlock, type AddressValue } from "./address-value";
import { PinPicker } from "./PinPicker";

export { addressValue, pinWire, type AddressValue } from "./address-value";

const LOOKUP_TIMEOUT_MS = 8000;

type Lookup = { status: string; match: { label: string; lat: number; lng: number } | null };

/** `osm`: this page's Google map fell back to OpenStreetMap, so the lookup does too (maps and lookups go together). */
async function lookup(q: string, osm: boolean): Promise<Lookup | null> {
  try {
    const res = await fetch(`/api/v1/geocode?q=${encodeURIComponent(q)}${osm ? "&osm=1" : ""}`, { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    if (!res.ok) return null;
    return (await res.json()).data ?? null;
  } catch {
    return null;
  }
}

/** The field once the lookup of `q` answered: verified (the pin follows unless placed by hand), a suggestion, or not verified. */
function afterLookup(now: AddressValue, q: string, r: Lookup | null): AddressValue {
  const found = r?.status === "match" ? r.match : null;
  // A suite or unit the person typed stays in the suggestion (the map never has one).
  const match = found ? { ...found, label: withUnit(q, found.label) } : null;
  const decision = addressDecision(q, match);
  const keepManual = now.pin === "manual";
  if (decision === "verified" && match) {
    return { ...now, state: "verified", suggestion: null, ...(keepManual ? {} : { lat: match.lat, lng: match.lng, pin: "auto" as const }) };
  }
  if (decision === "suggest" && match) return { ...now, state: "suggest", suggestion: match };
  return { ...now, state: "unverified", suggestion: null, unavailable: !r || r.status === "unavailable" };
}

/** What the lookup found, with the choice between a suggestion and the typed address. */
function LookupStatus({
  id,
  value,
  onUseSuggested,
  onKeepTyped,
  google,
}: Readonly<{ id: string; value: AddressValue; onUseSuggested: () => void; onKeepTyped: () => void; google: boolean }>) {
  return (
    <output id={id} aria-live="polite" className="flex flex-col gap-1.5 empty:hidden">
      {value.state === "checking" ? <p className="m-0 text-xs text-muted">Looking up the address.</p> : null}
      {value.state === "verified" ? <p className="m-0 text-xs font-medium text-success-ink">Found on the map.</p> : null}
      {value.state === "unverified" ? (
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <Chip tone="warning">Not verified</Chip>
          <span>{value.unavailable ? "The address lookup did not answer. It saves as typed." : "Saved as typed. Check it before deputies rely on it."}</span>
        </p>
      ) : null}
      {value.state === "suggest" && value.suggestion ? (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-subtle px-3 py-2.5">
          <p className="m-0 text-sm">
            <span className="text-muted">Did you mean </span>
            <span className="font-semibold">{value.suggestion.label}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={onUseSuggested}>
              Use suggested
            </Button>
            <Button size="sm" variant="secondary" onClick={onKeepTyped}>
              Keep as entered
            </Button>
          </div>
        </div>
      ) : null}
      {value.state !== "idle" && google ? <p className="m-0 text-micro text-muted">Address search by Google</p> : null}
      {value.state !== "idle" && !google ? (
        <p className="m-0 text-micro text-muted">
          Address search by{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer noopener">
            OpenStreetMap
          </a>
        </p>
      ) : null}
    </output>
  );
}

/** Suggestions shown while typing, at most this many, after this many characters and this pause. */
const SUGGESTIONS = 5;
const SUGGEST_FROM = 3;
const SUGGEST_PAUSE_MS = 250;

type Suggestion = { text: string; pick: GSuggestion };

/**
 * Google Places suggestions for a single-line address, as the person types: the list, the keyboard (arrow keys,
 * Enter, Escape) and choosing one, which fills the address and its point. Off with OpenStreetMap.
 */
function useSuggestions(maps: GoogleMaps | null) {
  const [items, setItems] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const token = useRef<unknown>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const asked = useRef("");
  const places = maps?.places ?? null;

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const close = () => {
    // A pending pause would ask anyway and reopen the list after the person left the field.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    asked.current = "";
    setItems([]);
    setActive(-1);
  };
  const ask = (text: string) => {
    if (!places) return;
    if (timer.current) clearTimeout(timer.current);
    const input = text.trim();
    if (input.length < SUGGEST_FROM) {
      close();
      return;
    }
    timer.current = setTimeout(() => {
      token.current ??= new places.AutocompleteSessionToken();
      asked.current = input;
      places.AutocompleteSuggestion.fetchAutocompleteSuggestions({ input, sessionToken: token.current, includedRegionCodes: ["us"] }).then(
        ({ suggestions }) => {
          if (asked.current !== input) return;
          setItems(suggestions.filter((s) => s.placePrediction).slice(0, SUGGESTIONS).map((s) => ({ text: s.placePrediction!.text.toString().replace(/,\s*USA$/, ""), pick: s })));
          setActive(-1);
        },
        // No suggestions is fine: the field still looks the address up when the person leaves it.
        () => close(),
      );
    }, SUGGEST_PAUSE_MS);
  };
  /** The chosen place's address and point, or null when Google gave none. Ends the suggestion session. */
  const choose = async (s: Suggestion): Promise<{ label: string; lat: number; lng: number } | null> => {
    close();
    token.current = null;
    const place = s.pick.placePrediction!.toPlace();
    try {
      await place.fetchFields({ fields: ["formattedAddress", "location"] });
    } catch {
      return null;
    }
    if (!place.location) return null;
    return { label: (place.formattedAddress ?? s.text).replace(/,\s*USA$/, ""), lat: place.location.lat(), lng: place.location.lng() };
  };
  return { enabled: Boolean(places), items, active, setActive, ask, close, choose };
}

type Ref<T> = { current: T };

/**
 * The field's two lookups: `check` when the person leaves it (skipped when the address was already checked), and
 * `pick` when they choose a Google suggestion (its address and point, verified, so leaving looks nothing up).
 */
function useLookups(o: { latest: Ref<AddressValue>; checked: Ref<string>; report: Ref<(v: AddressValue) => void>; osm: boolean; suggest: ReturnType<typeof useSuggestions>; selection: Ref<number> }) {
  const { latest, checked, report, osm, suggest, selection } = o;
  const check = async () => {
    const q = latest.current.address.trim();
    if (!q || q === checked.current) return;
    checked.current = q;
    report.current({ ...latest.current, state: "checking", suggestion: null, unavailable: false });
    const r = await lookup(q, osm);
    const now = latest.current;
    if (now.address.trim() !== q) return;
    report.current(afterLookup(now, q, r));
  };
  const pick = async (i: number) => {
    const s = suggest.items[i];
    if (!s) return;
    // A newer edit or choice bumps the generation; this choice's answer is then dropped.
    selection.current += 1;
    const mine = selection.current;
    checked.current = s.text;
    report.current({ ...latest.current, address: s.text, state: "checking", suggestion: null, unavailable: false });
    const place = await suggest.choose(s);
    if (selection.current !== mine) return;
    if (!place) {
      // Google gave the words but no point: look it up as if typed.
      checked.current = "";
      void check();
      return;
    }
    checked.current = place.label;
    report.current({ address: place.label, lat: place.lat, lng: place.lng, pin: "auto", state: "verified", suggestion: null });
  };
  return { check, pick };
}

/** "Use suggested": the suggested address, verified; a pin placed by hand stays where it is. */
function withSuggestion(value: AddressValue): AddressValue | null {
  const s = value.suggestion;
  if (!s) return null;
  const manual = value.pin === "manual";
  return { address: s.label, lat: manual ? value.lat : s.lat, lng: manual ? value.lng : s.lng, pin: manual ? "manual" : "auto", state: "verified", suggestion: null };
}

/** The field's combobox wiring while suggestions are on: arrow keys move, Enter chooses, Escape closes. */
function comboboxProps(suggest: ReturnType<typeof useSuggestions>, listId: string, pick: (i: number) => void) {
  const open = suggest.items.length > 0;
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    const n = suggest.items.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      suggest.setActive((a) => (e.key === "ArrowDown" ? (a + 1) % n : (a - 1 + n) % n));
    } else if (e.key === "Enter" && suggest.active >= 0) {
      e.preventDefault();
      pick(suggest.active);
    } else if (e.key === "Escape") {
      suggest.close();
    }
  };
  return {
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": listId,
    "aria-activedescendant": open && suggest.active >= 0 ? `${listId}-${suggest.active}` : undefined,
    onKeyDown,
  };
}

/**
 * The suggestions under the field, with Google's credit. An ARIA listbox rather than a native datalist: datalist
 * suggestions are unreliable on Firefox for Android, which deputies use, and cannot carry the credit.
 */
function SuggestionList({ id, label, items, active, onPick }: Readonly<{ id: string; label: string; items: Suggestion[]; active: number; onPick: (i: number) => void }>) {
  return (
    <div className={items.length ? "absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-md border border-line bg-surface shadow-float" : "hidden"}>
      {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- the combobox pattern; see above */}
      <ul id={id} role="listbox" aria-label={`Suggestions for ${label}`} className="m-0 list-none p-1">
        {items.map((s, i) => (
          // eslint-disable-next-line jsx-a11y/prefer-tag-over-role -- the combobox pattern; see above
          <li
            key={s.text}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === active}
            // Keeps the focus in the field, so leaving it does not look the typed text up first.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(i)}
            // The keys work from the field (aria-activedescendant); this covers an option that has the focus itself.
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onPick(i);
              }
            }}
            className="flex min-h-11 cursor-pointer items-center rounded-sm px-3 text-sm aria-selected:bg-accent-soft aria-selected:text-link hover:bg-subtle"
          >
            {s.text}
          </li>
        ))}
      </ul>
      <p className="m-0 border-t border-divider px-3 py-1.5 text-right text-micro text-muted">Powered by Google</p>
    </div>
  );
}

const autoCompleteFor = (suggesting: boolean) => (suggesting ? "off" : "street-address");
const noSubscribe = () => () => {};

/** The single-line address input, with Google's suggestions under it when they are on. */
function SuggestingInput({
  control,
  suggest,
  listId,
  label,
  onEdit,
  onPick,
}: Readonly<{ control: React.ComponentProps<typeof Input>; suggest: ReturnType<typeof useSuggestions>; listId: string; label: string; onEdit: (text: string) => void; onPick: (i: number) => void }>) {
  if (!suggest.enabled) return <Input {...control} onChange={(e) => onEdit(e.target.value)} />;
  return (
    <div className="relative">
      <Input {...control} {...comboboxProps(suggest, listId, onPick)} onChange={(e) => onEdit(e.target.value)} />
      <SuggestionList id={listId} label={label} items={suggest.items} active={suggest.active} onPick={onPick} />
    </div>
  );
}

/** The pin picker on the agency's provider: Google's when chosen and loaded, else OpenStreetMap's (with a note for staff). */
function AddressPin({ config, google, point, onMove, label }: Readonly<{ config: MapConfig; google: ReturnType<typeof useGoogleMaps>; point: { lat: number; lng: number } | null; onMove: (p: { lat: number; lng: number }) => void; label: string }>) {
  if (google.state === "ready" && google.maps) return <GooglePinPicker maps={google.maps} config={config} point={point} onMove={onMove} label={label} />;
  if (google.state === "loading") return <section aria-label={`Map: ${label}`} aria-busy="true" className="ed-map h-70 w-full rounded-md border border-line md:h-96" />;
  return (
    <div className="flex flex-col gap-1.5">
      <MapFallbackNotice config={config} failed={google.state === "failed"} />
      <PinPicker config={config} point={point} onMove={onMove} label={label} />
    </div>
  );
}

/**
 * An address input that looks the address up on the agency's map provider (OpenStreetMap, or Google with
 * suggestions while typing) when the person leaves it. A different match is
 * offered as "Did you mean"; no match, a failed lookup or "Keep as entered" shows Not verified. With `pin`, a map
 * with a draggable pin follows, and a pin placed by hand wins over the lookup. A "Did you mean" waiting for an answer
 * blocks the form's save at this field (owner decision 2026-11-29).
 */
export function AddressField({
  label,
  hint,
  value,
  onChange,
  pin = false,
  multiline = false,
  required,
  maxLength = 300,
  id: givenId,
}: Readonly<{
  label: string;
  hint?: string;
  value: AddressValue;
  onChange: (v: AddressValue) => void;
  pin?: boolean;
  multiline?: boolean;
  required?: boolean;
  maxLength?: number;
  id?: string;
}>) {
  const auto = useId();
  const id = givenId ?? auto;
  const hintId = `${id}-hint`;
  const statusId = `${id}-status`;
  const map = useMapConfig();
  const google = useGoogleMaps(map);
  const suggest = useSuggestions(!multiline && google.state === "ready" ? google.maps : null);
  const listId = `${id}-suggestions`;
  const checked = useRef(value.address.trim());
  const latest = useRef(value);
  // The lookup answers after other fields may have changed: always report through the newest onChange.
  const report = useRef(onChange);
  useLayoutEffect(() => {
    latest.current = value;
    report.current = onChange;
  });
  // False on the server and while the page hydrates, so the pin map is drawn only in the browser.
  const mounted = useSyncExternalStore(noSubscribe, () => true, () => false);

  // The browser refuses the form's submit at this field while the address waits for an answer.
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const block = addressSaveBlock(value);
  useEffect(() => field.current?.setCustomValidity(block), [block]);

  const selection = useRef(0);
  const { check, pick } = useLookups({ latest, checked, report, osm: google.state === "failed", suggest, selection });

  const edit = (text: string) => {
    selection.current += 1;
    // A changed address makes any earlier pin stale, a hand-placed one included, and is looked up again on leaving.
    checked.current = "";
    onChange({ address: text, lat: null, lng: null, pin: null, state: "idle", suggestion: null });
    suggest.ask(text);
  };

  const useSuggested = () => {
    const next = withSuggestion(value);
    if (!next) return;
    checked.current = next.address;
    onChange(next);
  };
  const keepTyped = () => onChange({ ...value, state: "unverified", suggestion: null, unavailable: false });

  const describedBy = [hint ? hintId : null, value.state !== "idle" ? statusId : null].filter(Boolean).join(" ") || undefined;
  const control = {
    id,
    ref: field,
    value: value.address,
    required,
    maxLength,
    // Google's suggestions replace the browser's own while they are on.
    autoComplete: autoCompleteFor(suggest.enabled),
    "aria-describedby": describedBy,
    onBlur: () => {
      suggest.close();
      void check();
    },
  };
  const showPin = pin && map && mounted && value.address.trim() !== "" && value.state !== "checking" && value.state !== "suggest";

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {label}
      </label>
      {multiline ? (
        <TextArea {...control} onChange={(e) => edit(e.target.value)} className="min-h-18" />
      ) : (
        <SuggestingInput control={control} suggest={suggest} listId={listId} label={label} onEdit={edit} onPick={(i) => void pick(i)} />
      )}
      {hint ? (
        <p id={hintId} className="m-0 text-xs text-muted">
          {hint}
        </p>
      ) : null}
      <LookupStatus id={statusId} value={value} onUseSuggested={useSuggested} onKeepTyped={keepTyped} google={google.state === "ready" || google.state === "loading"} />
      {showPin ? (
        <>
          <AddressPin
            config={map}
            google={google}
            point={value.lat !== null && value.lng !== null ? { lat: value.lat, lng: value.lng } : null}
            onMove={(p) => report.current({ ...latest.current, lat: p.lat, lng: p.lng, pin: "manual" })}
            label={`${label} pin`}
          />
          {value.pin === "manual" ? <p className="m-0 text-xs text-muted">Pin placed by hand. It is used instead of the address lookup.</p> : null}
        </>
      ) : null}
    </div>
  );
}
