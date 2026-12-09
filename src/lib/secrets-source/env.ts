import { readFileSync } from "node:fs";
import { SecretSourceError, setting, type Env, type SecretSource } from "./common";

type ReadFile = (path: string) => string;

/**
 * SECRETS_SOURCE=env: the environment as it is (app.env under Compose), plus the <NAME>_FILE convention of Docker and
 * Kubernetes secrets: when FILE_MASTER_KEY_FILE names a file, FILE_MASTER_KEY is read from it. One line break at the
 * end of the file is dropped. Setting both NAME and NAME_FILE is refused, so it is clear which one is used.
 */
export function envSource(readFile: ReadFile = (path) => readFileSync(path, "utf8")): SecretSource {
  return { load: ({ env, names }) => fromFiles(readFile, env, names) };
}

function fromFiles(readFile: ReadFile, env: Env, names: readonly string[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of names) {
    const path = setting(env, `${name}_FILE`);
    if (!path) continue;
    if (setting(env, name)) throw new SecretSourceError(`${name} and ${name}_FILE are both set. Keep one of them.`);
    const value = readSecretFile(readFile, `${name}_FILE`, path);
    if (!value) throw new SecretSourceError(`${name}_FILE names ${path}, which is empty.`);
    values[name] = value;
  }
  return values;
}

function readSecretFile(readFile: ReadFile, settingName: string, path: string): string {
  try {
    return readFile(path).replace(/\r?\n$/, "");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code ?? "read error";
    throw new SecretSourceError(`${settingName} names ${path}, which cannot be read (${code}).`);
  }
}
