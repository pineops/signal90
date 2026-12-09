"use client";

import { useEffect, useRef, useState } from "react";
import { agencyFormatter } from "@/domain/time/agency-time";
import { Button } from "../components/Button";
import { SignOutButton } from "./SignOutButton";

type Info = { expiresAt: string; untrusted: boolean; canExtend: boolean };

/** How long before the end the warning shows. */
const WARN_MS = 10 * 60_000;
const clock = agencyFormatter({ hour: "numeric", minute: "2-digit" });

async function call(method: "GET" | "POST"): Promise<Info | null> {
  const res = await fetch("/api/v1/me/session", { method, cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return ((await res.json()) as { data: Info }).data;
}

/**
 * Ten minutes before an untrusted (12-hour) sign-in ends, a dialog says when, and offers another hour (WCAG 2.2.1),
 * up to 10 hours more. Escape (or Close, once no more hours are left) closes it without extending. A trusted device's sign-in never shows it. The end is
 * read when the app opens and each time the window comes back into focus, so a device that slept still warns.
 */
export function SessionWarning() {
  const [info, setInfo] = useState<Info | null>(null);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const stayButton = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  // Counts successful "Stay signed in"s, so a read that started before one cannot put back the old end.
  const extended = useRef(0);

  useEffect(() => {
    let alive = true;
    const load = () => {
      const started = extended.current;
      void call("GET").then((next) => {
        if (alive && next && started === extended.current) setInfo(next);
      });
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      alive = false;
      window.removeEventListener("focus", load);
    };
  }, []);

  useEffect(() => {
    if (!info?.untrusted) return;
    const end = Date.parse(info.expiresAt);
    if (end <= Date.now()) return;
    const timer = setTimeout(() => setOpen(true), Math.max(0, end - WARN_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [info]);

  useEffect(() => {
    const d = dialog.current;
    if (open && d && !d.open) {
      d.showModal();
      // Stay signed in takes focus (or the heading, after the last hour), never Sign out: someone typing when it opens
      // must not sign out by pressing Enter.
      (stayButton.current ?? title.current)?.focus();
    }
    if (!open && d?.open) d.close();
  }, [open]);

  async function stay() {
    setBusy(true);
    setFailed(false);
    const next = await call("POST");
    setBusy(false);
    if (!next) {
      setFailed(true);
      return;
    }
    extended.current += 1;
    setInfo(next);
    setOpen(false);
  }

  if (!info?.untrusted) return null;
  const at = clock.format(new Date(info.expiresAt));
  return (
    <dialog
      ref={dialog}
      aria-labelledby="session-warning-title"
      onClose={() => setOpen(false)}
      className="m-auto w-[min(92vw,28rem)] rounded-2xl border border-line bg-surface p-0 text-ink backdrop:bg-ink/40"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 ref={title} id="session-warning-title" tabIndex={-1} className="m-0 text-lg font-bold">
          You&apos;ll be signed out at {at}
        </h2>
        <p className="m-0">{info.canExtend ? "Stay signed in to keep working for another hour." : "Save your work. You'll need to sign in again."}</p>
        {failed ? (
          <p className="m-0 text-sm text-danger-ink" role="alert">
            Could not keep you signed in. Check your connection and try again.
          </p>
        ) : null}
        <div className="flex flex-wrap items-start justify-end gap-2">
          <SignOutButton />
          {info.canExtend ? (
            <Button ref={stayButton} busy={busy} onClick={() => void stay()}>
              Stay signed in
            </Button>
          ) : (
            // A way to get back to the page to save, on a phone with no Escape key.
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Close
            </Button>
          )}
        </div>
      </div>
    </dialog>
  );
}
