"use client";

import { Button } from "@/ui/components/Button";

/** An unexpected error on a signed-in page: the app's frame stays, with one way to try again. */
export default function AppError({ retry }: Readonly<{ error: Error & { digest?: string }; retry: () => void }>) {
  return (
    <div className="flex flex-col items-start gap-4">
      <title>Something went wrong | Signal 90</title>
      <h1 className="m-0 text-2xl font-bold md:text-3xl">Something went wrong</h1>
      <p className="m-0 text-muted">The page could not load. Try again, or come back in a few minutes.</p>
      <Button onClick={retry}>Try again</Button>
    </div>
  );
}
