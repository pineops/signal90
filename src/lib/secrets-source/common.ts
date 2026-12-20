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

/** The key each rotation command changes, by ROLE. It also needs that key's old value, as <NAME>_OLD. */
export const ROTATIONS = { "rotate-file-key": "FILE_MASTER_KEY", "rotate-secrets-key": "SECRETS_KEY" } as const;
export type Rotation = (typeof ROTATIONS)[keyof typeof ROTATIONS];

/** The name the old value of a rotated key is asked for by. */
export const oldName = (rotation: Rotation): string => `${rotation}_OLD`;

/** Every old key name, each asked for only by its own rotation command. */
export const OLD_NAMES = Object.values(ROTATIONS).map(oldName);

/** Every app container needs these; a rotation also needs its old key. */
export const REQUIRED_NAMES = ["FILE_MASTER_KEY", "SECRETS_KEY", "BETTER_AUTH_SECRET"] as const;

/** `rotation` is the key a rotation command changes, else null. `names` already includes its old key then. */
export type SecretRequest = { env: Env; names: readonly string[]; rotation: Rotation | null };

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
