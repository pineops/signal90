"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { ActionStatus, uploadResult } from "./use-action";

type Msg = { ok: boolean; text: string } | null;

async function errorOf(res: Response): Promise<string | undefined> {
  return ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message;
}

/**
 * Adds a PDF for the deputies on one detail (a security log form, a site map). Coordinators, admins and the detail's
 * vendor. Posts to the API (multipart), so a file up to the shared upload limit skips the server action body limit.
 */
export function AddDeputyDocument({ jobId, maxBytes }: Readonly<{ jobId: string; maxBytes: number }>) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // Changing the key empties the file input after an upload.
  const [fileKey, setFileKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const limitMb = Math.round(maxBytes / (1024 * 1024));
  const tooBig = !!file && file.size > maxBytes;
  return (
    <form
      aria-label="Add a document for deputies"
      className="flex flex-col gap-3 border-t border-divider pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file || tooBig) return;
        setBusy(true);
        setMsg(null);
        try {
          const body = new FormData();
          body.set("label", label);
          body.set("file", file);
          const res = await fetch(`/api/v1/jobs/${jobId}/documents`, { method: "POST", body });
          if (res.ok) {
            setMsg({ ok: true, text: "Document added." });
            setLabel("");
            setFile(null);
            setFileKey((k) => k + 1);
            router.refresh();
          } else {
            setMsg({ ok: false, text: (await errorOf(res)) ?? `The document was not added. Use a PDF up to ${limitMb} MB.` });
          }
        } catch {
          setMsg({ ok: false, text: "The document was not added. Check your connection and try again." });
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3 className="m-0 text-body font-semibold">Add a document for deputies</h3>
      <p className="m-0 text-sm text-muted">A PDF such as a security log form or a site map. Every deputy who can open this detail sees it, before signing up too.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Document name" hint="Optional. The file name is used when blank.">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={200} />
        </FormField>
        <FormField label="PDF file" hint={`PDF only, up to ${limitMb} MB.`} error={tooBig ? `This file is larger than ${limitMb} MB. Use a smaller copy.` : undefined}>
          <Input key={fileKey} type="file" accept=".pdf,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required className="py-2" />
        </FormField>
      </div>
      <Button type="submit" size="sm" variant="secondary" busy={busy} disabled={!file || tooBig} className="w-fit">
        Add document
      </Button>
      <ActionStatus result={uploadResult(msg)} />
    </form>
  );
}

/** Removes one document for deputies from the detail. */
export function RemoveDeputyDocument({ jobId, attachmentId, label }: Readonly<{ jobId: string; attachmentId: string; label: string }>) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        busy={busy}
        aria-label={`Remove ${label}`}
        onClick={async () => {
          setBusy(true);
          setMsg(null);
          try {
            const res = await fetch(`/api/v1/jobs/${jobId}/documents/${attachmentId}`, { method: "DELETE" });
            if (res.ok) router.refresh();
            else setMsg({ ok: false, text: (await errorOf(res)) ?? "The document was not removed. Try again." });
          } catch {
            setMsg({ ok: false, text: "The document was not removed. Check your connection and try again." });
          } finally {
            setBusy(false);
          }
        }}
      >
        Remove
      </Button>
      <ActionStatus result={uploadResult(msg)} />
    </>
  );
}
