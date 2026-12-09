"use client";

import "./globals.css";

/** An error in the root layout itself: a plain page of its own, since the app's frame could not load. */
export default function GlobalError({ retry }: Readonly<{ error: Error & { digest?: string }; retry: () => void }>) {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong | Signal 90</title>
        <main className="mx-auto flex min-h-dvh w-full max-w-110 flex-col gap-4 px-6 pt-14">
          <h1 className="m-0 text-2xl font-bold">Something went wrong</h1>
          <p className="m-0 text-muted">Signal 90 could not load. Try again, or come back in a few minutes.</p>
          <button type="button" onClick={retry} className="min-h-11 w-fit rounded-lg bg-accent px-4 font-semibold text-on-accent">
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
