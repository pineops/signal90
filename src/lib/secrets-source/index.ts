/**
 * Where the app's secrets come from, chosen by SECRETS_SOURCE: env (the default: app.env or the environment, plus
 * <NAME>_FILE), aws (AWS Secrets Manager) or infisical. docker-entrypoint.sh runs src/bootstrap/load-secrets.ts at
 * container start, which uses this to print `export` lines the entry point evaluates, so every role gets the values
 * in memory and nothing is written to disk. A new source is one file with a SecretSource, added to SOURCES.
 *
 * Precedence: a name the source holds wins over the environment; a name it does not hold keeps the environment's
 * value. Steps: docs/self-hosting.md, "Where secrets come from".
 */
import { awsSource } from "./aws";
import { REQUIRED_NAMES, ROTATIONS, SECRET_NAMES, SecretSourceError, oldName, setting, type Env, type Rotation, type SecretSource } from "./common";
import { envSource } from "./env";
import { infisicalSource } from "./infisical";

export { SecretSourceError } from "./common";

export const SOURCES: Readonly<Record<string, () => SecretSource>> = {
  env: () => envSource(),
  aws: () => awsSource(),
  infisical: () => infisicalSource(),
};

/** SECRETS_SOURCE, or "env" when it is unset or empty. */
export function sourceName(env: Env): string {
  return setting(env, "SECRETS_SOURCE") || "env";
}

/** The names asked for: a rotation also needs the old value of the key it changes, and no other old key. */
export function secretNames(rotation: Rotation | null): string[] {
  return rotation ? [...SECRET_NAMES, oldName(rotation)] : [...SECRET_NAMES];
}

/** The key `role` changes, when it is a rotation command. */
function rotationFor(role: string): Rotation | null {
  return Object.hasOwn(ROTATIONS, role) ? ROTATIONS[role as keyof typeof ROTATIONS] : null;
}

/**
 * Loads the secrets for `role` from the chosen source. Returns only the names the source holds (with a value), which
 * the caller sets over the environment. Throws a SecretSourceError for an unknown source, a source that cannot be
 * read, or a required name that is neither in the source nor in the environment.
 */
export async function resolveSecrets(env: Env, role: string, sources: Readonly<Record<string, () => SecretSource>> = SOURCES): Promise<Record<string, string>> {
  const name = sourceName(env);
  const make = Object.hasOwn(sources, name) ? sources[name] : undefined;
  if (!make) throw new SecretSourceError(`SECRETS_SOURCE must be ${Object.keys(sources).join(", ")} (got "${name}").`);
  const rotation = rotationFor(role);
  const names = secretNames(rotation);
  const held = await make().load({ env, names, rotation });

  const values: Record<string, string> = {};
  for (const n of names) {
    const value = held[n];
    if (typeof value !== "string" || value === "") continue;
    if (value.includes("\0")) throw new SecretSourceError(`${n} holds a NUL character, which an environment variable cannot carry.`);
    values[n] = value;
  }
  const required: string[] = rotation ? [...REQUIRED_NAMES, oldName(rotation)] : [...REQUIRED_NAMES];
  const missing = required.filter((n) => !values[n] && !setting(env, n));
  if (missing.length > 0) {
    throw new SecretSourceError(`${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not in the source or the environment.`);
  }
  return values;
}

/** A quote inside single quotes: close them, an escaped quote, open them again. */
const QUOTE_IN_QUOTES = String.raw`'\''`;

/** POSIX shell single quotes: everything inside is literal. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", QUOTE_IN_QUOTES)}'`;
}

/** One `export NAME='value'` line per secret, for the entry point to eval. Names come from SECRET_NAMES only. */
export function exportLines(values: Record<string, string>): string {
  return Object.entries(values)
    .map(([n, v]) => `export ${n}=${shellQuote(v)}\n`)
    .join("");
}
