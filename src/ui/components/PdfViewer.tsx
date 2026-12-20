"use client";

import { useEffect, useRef, useState } from "react";
import { Notice } from "./Notice";

/** Pages are drawn at most this sharp, so a phone with a 3x screen does not draw a W-9 nine times over. */
const MAX_PIXEL_RATIO = 2;

type State = { status: "loading" } | { status: "ready"; pages: number } | { status: "failed" };

/**
 * A PDF drawn into the page, one canvas per page with its words in a text layer over it (read by screen readers and
 * selectable), with the bundled PDF reader (no browser plug-in, no scripts from
 * the file: its form scripts never run). The file is fetched with no-store, so neither the browser cache nor the
 * service worker keeps a copy; each fetch is one audited view on the server. The pages scroll inside a labeled,
 * focusable region. On failure it says so and points to `fallback` (such as the download link).
 */
export function PdfViewer({
  src,
  title,
  fallback,
  className = "h-[70vh] min-h-96",
  docName = "the W-9",
}: Readonly<{ src: string; title: string; fallback?: React.ReactNode; className?: string; /** What the PDF is, in the loading and failure lines ("the W-9", "the invoice"). */ docName?: string }>) {
  const box = useRef<HTMLDivElement>(null);
  // The outcome of drawing one file; a new src or title is loading until its own outcome arrives.
  const [drawn, setDrawn] = useState<{ src: string; title: string; state: State } | null>(null);
  const state: State = drawn?.src === src && drawn.title === title ? drawn.state : { status: "loading" };

  useEffect(() => {
    let alive = true;
    let destroy = () => {};
    // Closing the viewer stops a download still on its way.
    const abort = new AbortController();
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (!alive) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
        const res = await fetch(src, { cache: "no-store", credentials: "same-origin", signal: abort.signal });
        if (!res.ok || res.headers.get("content-type") !== "application/pdf") throw new Error(`status ${res.status}`);
        const data = new Uint8Array(await res.arrayBuffer());
        // Closed meanwhile: start no reader (its worker would never be released).
        if (!alive) return;
        const task = pdfjs.getDocument({ data, isEvalSupported: false, enableXfa: false });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        const holder = box.current;
        if (!alive || !holder) return;
        holder.replaceChildren();
        const ratio = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
        // Sequential: each page is drawn after the last, in order, so the first page shows first.
        for (let n = 1; n <= doc.numPages; n++) {
          const page = await doc.getPage(n);
          if (!alive) return;
          const width = Math.max(holder.clientWidth - 2, 280);
          const scale = width / page.getViewport({ scale: 1 }).width;
          const viewport = page.getViewport({ scale: scale * ratio });
          // One page: the drawing for the eye, and over it the page's words, invisible but read and selectable.
          const sheet = document.createElement("div");
          sheet.setAttribute("role", "group");
          sheet.setAttribute("aria-label", `${title}, page ${n} of ${doc.numPages}`);
          sheet.className = "pdf-page relative ring-1 ring-line";
          sheet.style.setProperty("--total-scale-factor", String(scale));
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = `${Math.floor(viewport.width / ratio)}px`;
          canvas.setAttribute("aria-hidden", "true");
          canvas.className = "block";
          const words = document.createElement("div");
          words.className = "textLayer";
          sheet.append(canvas, words);
          holder.append(sheet);
          await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise; // NOSONAR: pages drawn in order, the first shows first
          await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: words, viewport: page.getViewport({ scale }) }).render(); // NOSONAR: in page order
        }
        if (alive) setDrawn({ src, title, state: { status: "ready", pages: doc.numPages } });
      } catch {
        if (alive) setDrawn({ src, title, state: { status: "failed" } });
      }
    })();
    return () => {
      alive = false;
      abort.abort();
      destroy();
      // The outcome belonged to this load: going back to the same file later loads it afresh.
      setDrawn(null);
    };
  }, [src, title]);

  return (
    <div className="flex flex-col gap-2" data-testid="pdf-viewer" data-state={state.status}>
      {/* A labeled region that scrolls on its own; focusable so the keyboard can scroll it. */}
      <section
        aria-label={title}
        aria-busy={state.status === "loading"}
        tabIndex={0} // NOSONAR: a scroll region must be keyboard-focusable (axe scrollable-region-focusable)
        className={`overflow-auto rounded-md border border-line bg-sunken p-2 ${state.status === "failed" ? "hidden" : ""} ${className}`}
      >
        <div ref={box} className="flex flex-col items-center gap-2" />
        {state.status === "loading" ? <p className="m-0 p-4 text-center text-sm text-muted">Opening {docName}.</p> : null}
      </section>
      {state.status === "failed" ? (
        <Notice tone="danger">
          {docName.charAt(0).toUpperCase() + docName.slice(1)} could not be shown here. {fallback}
        </Notice>
      ) : null}
      {state.status === "ready" ? (
        <p className="m-0 text-xs text-muted" data-numeric>
          {state.pages === 1 ? "1 page" : `${state.pages} pages`}. Shown here only, never saved on this device.
        </p>
      ) : null}
    </div>
  );
}
