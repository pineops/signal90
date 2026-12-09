/**
 * What to show when a server action call throws. An error thrown on the server reaches the browser with a digest;
 * a request that never got an answer has none. Telling them apart keeps a server failure from reading as a
 * connection problem.
 */
export function failedCallMessage(e: unknown): string {
  const digest = (e as { digest?: unknown } | null)?.digest;
  return typeof digest === "string"
    ? "Something went wrong on the server. Reload the page to see whether it saved before you try again, and tell an admin if it keeps happening."
    : "That did not go through. Check your connection and try again.";
}
