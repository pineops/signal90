/** Drizzle's query errors end with "params: ..." (the query's values, which can be personal data): cut it off. */
function withoutParams(text: string): string {
  const at = text.indexOf("params:");
  return at === -1 ? text : text.slice(0, at).trimEnd();
}

function one(err: unknown): string {
  if (!(err instanceof Error)) return typeof err === "string" ? withoutParams(err) : "Unknown error";
  const code = (err as { code?: unknown }).code;
  const tag = typeof code === "string" || typeof code === "number" ? ` [${code}]` : "";
  return `${err.name}${tag}: ${withoutParams(err.message)}`;
}

/**
 * An error for the log: its name, code and message, and those of its causes (Drizzle wraps the driver's error), with
 * no query parameters and no stack. Log this instead of the error object, whose message and stack carry the params.
 */
export function errorForLog(err: unknown): string {
  const parts = [one(err)];
  let cur = err instanceof Error ? err.cause : undefined;
  for (let i = 0; cur !== undefined && cur !== null && i < 4; i++) {
    parts.push(one(cur));
    cur = cur instanceof Error ? cur.cause : undefined;
  }
  return parts.join("; caused by ");
}
