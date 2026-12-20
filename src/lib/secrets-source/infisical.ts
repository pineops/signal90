import { SecretSourceError, requireSettings, setting, type Env, type SecretSource } from "./common";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 15_000;

type RawSecret = { secretKey?: unknown; secretValue?: unknown };
type SecretsBody = { secrets?: unknown; imports?: unknown };

/** The entries of a list that look like objects; anything else in the answer is skipped rather than crashing. */
function objects<T>(list: unknown): T[] {
  return Array.isArray(list) ? list.filter((x): x is T => typeof x === "object" && x !== null) : [];
}

/**
 * SECRETS_SOURCE=infisical, over Infisical's REST API: a universal auth machine identity logs in, then reads the
 * secrets of one project, environment and folder. Secrets imported into that folder are read too; a secret stored in
 * the folder itself wins over an imported one. A rotation reads its old key (FILE_MASTER_KEY_OLD or SECRETS_KEY_OLD)
 * as its own secret name.
 */
export function infisicalSource(fetchImpl: FetchLike = fetch): SecretSource {
  return {
    async load({ env, names }) {
      requireSettings(env, ["INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET", "INFISICAL_PROJECT_ID", "INFISICAL_ENVIRONMENT"]);
      const site = withoutTrailingSlashes(setting(env, "INFISICAL_SITE_URL") || "https://app.infisical.com");
      const token = await logIn(fetchImpl, site, env);
      const body = await readSecrets(fetchImpl, site, env, token);
      const held = new Map<string, unknown>();
      // Imports first, so the folder's own secrets replace them.
      for (const group of objects<{ secrets?: unknown }>(body.imports)) {
        for (const s of objects<RawSecret>(group.secrets)) held.set(String(s.secretKey), s.secretValue);
      }
      for (const s of objects<RawSecret>(body.secrets)) held.set(String(s.secretKey), s.secretValue);
      const values: Record<string, string> = {};
      for (const name of names) {
        const value = held.get(name);
        if (typeof value === "string") values[name] = value;
      }
      return values;
    },
  };
}

function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

async function logIn(fetchImpl: FetchLike, site: string, env: Env): Promise<string> {
  const body = await call(fetchImpl, "Infisical login", `${site}/api/v1/auth/universal-auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId: setting(env, "INFISICAL_CLIENT_ID"), clientSecret: setting(env, "INFISICAL_CLIENT_SECRET") }),
  });
  const token = (body as { accessToken?: unknown }).accessToken;
  if (typeof token !== "string" || !token) throw new SecretSourceError("Infisical login answered without an access token.");
  return token;
}

async function readSecrets(fetchImpl: FetchLike, site: string, env: Env, token: string): Promise<SecretsBody> {
  const query = new URLSearchParams({
    projectId: setting(env, "INFISICAL_PROJECT_ID"),
    environment: setting(env, "INFISICAL_ENVIRONMENT"),
    secretPath: setting(env, "INFISICAL_SECRET_PATH") || "/",
    expandSecretReferences: "true",
    includeImports: "true",
  });
  const body = await call(fetchImpl, "Reading Infisical secrets", `${site}/api/v4/secrets?${query}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!Array.isArray((body as SecretsBody).secrets)) throw new SecretSourceError("Infisical answered without a list of secrets.");
  return body as SecretsBody;
}

/** One request; any failure becomes a message with the HTTP status and Infisical's own short message. */
async function call(fetchImpl: FetchLike, what: string, url: string, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const code = (err as { cause?: { code?: string } } | null)?.cause?.code;
    const cause = code ? ` (${code})` : "";
    throw new SecretSourceError(`${what} failed: ${err instanceof Error ? err.message : String(err)}${cause}.`);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as { message?: unknown } | null)?.message;
    const detail = typeof message === "string" && message ? `: ${message.slice(0, 200)}` : "";
    throw new SecretSourceError(`${what} failed with HTTP ${res.status}${detail}.`);
  }
  if (!body || typeof body !== "object") throw new SecretSourceError(`${what} answered with something other than JSON.`);
  return body;
}
