const DELIMITER = /[\s,;<>"']/;

/**
 * The first `limit` characters of a message, cut back to the last delimiter so no token or address is split (a
 * split piece could slip past the redaction patterns). With no delimiter in reach, the whole start reads as redacted.
 */
function readStart(message: string, limit: number): string {
  if (message.length <= limit || DELIMITER.test(message[limit])) return message.slice(0, limit);
  for (let i = limit - 1; i >= 0; i--) if (DELIMITER.test(message[i])) return message.slice(0, i);
  return "[redacted]";
}

/**
 * A provider error safe to show staff: email addresses, key or token values and long secret-looking strings are
 * replaced, and it is kept short. Only the start of a very long message is read, so the patterns stay fast.
 */
export function redactProviderError(message: string): string {
  const out = readStart(message, 2000)
    // Starts only where a word starts, and the domain is dot-separated labels: no backtracking on long runs.
    .replace(/(?<![^\s<>"'@,;])[^\s<>"'@,;]+@[^\s<>"'@,;.]+(?:\.[^\s<>"'@,;.]+)+/g, "[email]")
    // An Authorization value is dropped whole (scheme and credential), up to the end of its clause.
    .replace(/\b(authorization)(\s*[=:]\s*)[^\r\n,;]*/gi, "$1$2[redacted]")
    .replace(/\b(Bearer|Basic|Token)\s+[^\s,;]+/gi, "$1 [redacted]")
    .replace(/\b(api[_-]?key|access[_-]?key|token|password|passwd|secret|auth)(\s*[=:]\s*)(?!\[redacted\])\S+/gi, "$1$2[redacted]")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "[redacted]")
    .trim();
  return out.length > 300 ? `${out.slice(0, 297)}...` : out || "The email provider gave no reason.";
}
