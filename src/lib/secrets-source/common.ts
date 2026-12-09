/**
 * What every secrets source shares: the names it is asked for and the shape of a source. The list here is the one
 * place the secret names are kept (docker-entrypoint.sh repeats them in its <NAME>_FILE check; a test keeps the two
 * the same).
 */

export type Env = Record<string, string | undefined>;

/** The secrets the app reads. A source fills in the ones it holds; the rest keep what the environment has. */
export const SECRET_NAMES = [
  "FILE_MASTER_KEY",
  "SECRETS_KEY",
  "BETTER_AUTH_SECRET",
  "VAPID_PUBLIC_KEY",
  "VAPID_PRIVATE_KEY",
  "VAPID_SUBJECT",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

/** The old file key, asked for only by ROLE=rotate-file-key. */
export const OLD_FILE_KEY = "FILE_MASTER_KEY_OLD";

/** Every app container needs these; the rotation also needs OLD_FILE_KEY. */
export const REQUIRED_NAMES = ["FILE_MASTER_KEY", "SECRETS_KEY", "BETTER_AUTH_SECRET"] as const;

/** `rotation` is true for ROLE=rotate-file-key. `names` already includes OLD_FILE_KEY then. */
export type SecretRequest = { env: Env; names: readonly string[]; rotation: boolean };

/**
 * One place secrets can come from. `load` returns (or resolves to) the requested names it holds and leaves the
 * others out. It throws when the source cannot be read; messages name settings and secret names, never values.
 */
export type SecretSource = { load(request: SecretRequest): Record<string, string> | Promise<Record<string, string>> };

/** A problem the operator can fix: a missing setting, a refused request, a secret in the wrong shape. */
export class SecretSourceError extends Error {}

/** The trimmed value of a setting, or "" when it is unset. */
export function setting(env: Env, name: string): string {
  return env[name]?.trim() ?? "";
}

/** Throws one error naming every required setting that is empty. */
export function requireSettings(env: Env, names: readonly string[]): void {
  const missing = names.filter((n) => !setting(env, n));
  if (missing.length > 0) throw new SecretSourceError(`Set ${missing.join(", ")}.`);
}
