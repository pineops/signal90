import { Client } from "pg";

const PERF = Boolean(process.env.S90_PERF);

/** Counts every query any pg client sends while `fn` runs. With S90_PERF=1 it also prints the time and count. */
export async function measure<T>(label: string, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
  const original = Client.prototype.query;
  let queries = 0;
  Client.prototype.query = function (this: Client, ...args: unknown[]) {
    queries++;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  const started = performance.now();
  try {
    const value = await fn();
    if (PERF) console.log(`${label}: ${Math.round(performance.now() - started)} ms, ${queries} queries`);
    return { value, queries };
  } finally {
    Client.prototype.query = original;
  }
}
