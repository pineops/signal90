"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { Notice } from "@/ui/components/Notice";

const FAILED = "The quote could not be made. Try again.";

/** The server's reason when it gives one (a detail canceled meanwhile, everyone billed). */
async function failureText(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? FAILED;
}

/**
 * Print quote (owner decision 2026-12-03): the PDF a vendor can use to prepare checks, cash or payroll before the
 * detail, for everyone signed up and each vacant position. Include W-9s shows only when W-9 files are uploaded in the app (not when W-9s are off or kept outside).
 */
export function PrintQuote({ jobId, number, w9s }: Readonly<{ jobId: string; number: number; w9s: boolean }>) {
  const [withW9s, setWithW9s] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function print() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/jobs/${jobId}/quote${w9s && withW9s ? "?w9=1" : ""}`, { cache: "no-store", credentials: "same-origin" });
      if (!res.ok || res.headers.get("content-type") !== "application/pdf") {
        setError(res.ok ? FAILED : await failureText(res));
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `Quote - Detail ${number}.pdf`;
      link.click();
      // The download has its own copy once started.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch {
      setError(FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-sm font-semibold">Quote for the vendor</p>
      <p className="m-0 text-sm text-muted">What each deputy signed up would invoice for their scheduled hours, and each vacant position at the detail&apos;s full hours. The invoices after the detail are the amounts due.</p>
      {w9s ? (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={withW9s} onChange={(e) => setWithW9s(e.target.checked)} className="size-4.5 accent-accent" />Include W-9s
        </label>
      ) : null}
      <Button variant="secondary" busy={busy} className="w-fit" onClick={() => void print()}>
        Print quote
      </Button>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
    </div>
  );
}
