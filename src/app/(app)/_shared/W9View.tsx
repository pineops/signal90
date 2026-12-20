"use client";

import { useId, useState } from "react";
import { ActionLink } from "@/ui/components/Button";
import { PdfViewer } from "@/ui/components/PdfViewer";
import { Icon } from "@/ui/icons";
import { w9PageHref, w9ViewSrc } from "./w9-links";

/**
 * View a W-9 in the page (a toggle that draws it below, full width) or in a new tab, without downloading it. Every
 * view is in the audit log under the viewer's name, as a download is.
 */
export function W9View({ userId, w9Id, own = false, label = "View W-9", title }: Readonly<{ userId: string; w9Id: string; own?: boolean; label?: string; title: string }>) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-sm text-sm font-semibold text-link hover:text-link-hover"
        >
          <Icon name="chevronDown" size={16} className={`shrink-0 transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
          {open ? "Hide W-9" : label}
        </button>
        <OpenInNewTab w9Id={w9Id} />
      </div>
      {open ? (
        <div id={id}>
          <PdfViewer src={w9ViewSrc(userId, w9Id, own)} title={title} fallback={<>Use Open in new tab or Download.</>} />
        </div>
      ) : null}
    </div>
  );
}

/** Opens the full-page viewer in a new tab; it shows the W-9 there too, never as a download. */
export function OpenInNewTab({ w9Id }: Readonly<{ w9Id: string }>) {
  return (
    <ActionLink href={w9PageHref(w9Id)} target="_blank" rel="noopener" icon="external">
      Open in new tab
    </ActionLink>
  );
}

/** The W-9 drawn right away, for the review screen, where it sits beside Approve and Reject. */
export function W9ReviewViewer({ userId, w9Id, title }: Readonly<{ userId: string; w9Id: string; title: string }>) {
  return (
    <div className="flex flex-col gap-1">
      <PdfViewer src={w9ViewSrc(userId, w9Id, false)} title={title} fallback={<>Use Open in new tab or Download.</>} className="h-[60vh] min-h-96 md:h-[75vh]" />
      <OpenInNewTab w9Id={w9Id} />
    </div>
  );
}
