const TIMEOUT_MS = 3000;

/** A health check answers within three seconds, whatever the database does. */
export function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS).unref())]);
}
