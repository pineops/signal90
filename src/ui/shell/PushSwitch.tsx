"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Notice } from "../components/Notice";
import { readPushState, turnPushOff, turnPushOn, type PushActions } from "./push-device";
import type { PushState } from "./push-state";

const HELP: Record<PushState, string> = {
  on: "On for this device.",
  off: "Off for this device. Turn it on to get alerts here.",
  blocked: "Notifications are blocked for this site. Allow them in your browser settings.",
  install: "On iPhone, add Signal 90 to your Home Screen first, then open it from there.",
  unsupported: "This browser does not support push alerts.",
};

const PILL: Record<PushState, string> = { on: "Push on", off: "Push off", blocked: "Push blocked", install: "", unsupported: "" };

function helpText(state: PushState, devices: number | undefined): string {
  if (state !== "on" || devices === undefined) return HELP[state];
  return `${HELP.on} Push is on for ${devices} ${devices === 1 ? "device" : "devices"} in all.`;
}

type Props = Readonly<{ vapidKey: string; actions: PushActions; known: readonly string[]; variant: "header" | "card"; devices?: number }>;

/** This device's push state, read from the browser, and the toggle that changes it. */
function usePushSwitch({ vapidKey, actions, known }: Props) {
  const router = useRouter();
  const [state, setState] = useState<PushState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  useEffect(() => {
    let live = true;
    readPushState(known)
      .then((s) => {
        if (live) setState(s);
      })
      .catch(() => {
        if (live) setState("unsupported");
      });
    return () => {
      live = false;
    };
  }, [known]);

  const toggle = () =>
    start(async () => {
      const on = state === "on";
      setError(null);
      try {
        await (on ? turnPushOff(actions) : turnPushOn(vapidKey, actions));
        setState(on ? "off" : "on");
        // The refreshed page brings the new list of the person's endpoints (and the device count).
        router.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Push alerts could not be changed.");
        setState(await readPushState(known).catch(() => state));
      }
    });
  return { state, error, setError, busy, toggle };
}

/**
 * Push alerts on this device only: on, off, or why it cannot be. `known` are the person's push endpoints on the server.
 * The header shows a small pill; Profile's This device card shows the switch with a line of help.
 */
export function PushSwitch(props: Props) {
  const s = usePushSwitch(props);
  if (s.state === null) return null;
  return props.variant === "header" ? <HeaderPush {...s} state={s.state} /> : <CardPush {...s} state={s.state} devices={props.devices} />;
}

type View = { state: PushState; error: string | null; setError: (e: string | null) => void; busy: boolean; toggle: () => void };

function HeaderPush({ state, error, setError, busy, toggle }: Readonly<View>) {
  if (state === "unsupported" || state === "install") return null;
  const on = state === "on";
  return (
    <div className="relative">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={`${PILL[state]}, alerts on this device`}
        title={state === "blocked" ? HELP.blocked : "Push alerts on this device"}
        disabled={busy}
        onClick={state === "blocked" ? () => setError(HELP.blocked) : toggle}
        className="flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface pr-3 pl-1.5 text-sm font-medium text-ink hover:bg-subtle disabled:opacity-55 pointer-coarse:h-11"
      >
        <span aria-hidden="true" className={`relative h-5 w-8.5 rounded-full ${on ? "bg-accent" : "bg-line"}`}>
          <span className={`absolute top-0.75 size-3.5 rounded-full bg-surface transition-[left] duration-150 ${on ? "left-4.25" : "left-0.75"}`} />
        </span>
        {PILL[state]}
      </button>
      {error ? (
        <div className="absolute top-full right-0 z-30 mt-2 flex w-64 flex-col gap-2 rounded-md border border-danger-line bg-danger-soft p-3 shadow-float">
          <p role="alert" className="m-0 text-xs font-medium text-danger-ink">
            {error}
          </p>
          <button
            type="button"
            onClick={() => setError(null)}
            className="h-8 self-end rounded-sm px-2 text-xs font-semibold text-danger-ink hover:bg-danger-line/40 pointer-coarse:h-11"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}

function CardPush({ state, error, busy, toggle, devices }: Readonly<View & { devices?: number }>) {
  const on = state === "on";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">Push alerts</span>
        {state === "on" || state === "off" ? (
          <button
            type="button"
            role="switch"
            aria-checked={on}
            aria-label="Push alerts on this device"
            disabled={busy}
            onClick={toggle}
            className={`relative h-7 w-12 shrink-0 rounded-full disabled:opacity-55 ${on ? "bg-accent" : "bg-line"}`}
          >
            <span className={`absolute top-1 size-5 rounded-full bg-surface transition-[left] duration-150 ${on ? "left-6" : "left-1"}`} />
          </button>
        ) : null}
      </div>
      <p className="m-0 text-sm text-muted">{helpText(state, devices)}</p>
      {error ? (
        <Notice tone="danger" as="div">
          {error}
        </Notice>
      ) : null}
    </div>
  );
}
