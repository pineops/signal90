import { OLD_NAMES, SecretSourceError, oldName, requireSettings, setting, type SecretSource } from "./common";

export type GetSecretValue = (input: { SecretId: string; VersionStage: string }) => Promise<{ SecretString?: string }>;

type SecretsManagerSdk = {
  SecretsManagerClient: new (config: object) => { send(command: unknown): Promise<{ SecretString?: string }> };
  GetSecretValueCommand: new (input: object) => unknown;
};

// Loaded only when this source is chosen, so the other sources never load the SDK.
const SDK_PACKAGE = "@aws-sdk/client-secrets-manager";

/** The SDK client. Credentials come from the SDK's default chain (on EC2, the instance role); no keys are stored. */
async function sdkGetSecretValue(region: string): Promise<GetSecretValue> {
  const sdk = (await import(SDK_PACKAGE)) as SecretsManagerSdk;
  const client = new sdk.SecretsManagerClient({ region, requestHandler: { connectionTimeout: 5000, requestTimeout: 15000 } });
  return (input) => client.send(new sdk.GetSecretValueCommand(input));
}

/**
 * SECRETS_AWS_REGION, else AWS_REGION. The secret is a JSON object of NAME: value. A rotation (ROLE=rotate-file-key or
 * rotate-secrets-key) takes its key from the AWSCURRENT version and the old value from the AWSPREVIOUS version's same
 * name, so the operator only stores the new key as a new version of the same secret. One key changes at a time.
 */
export function awsSource(client?: GetSecretValue): SecretSource {
  return {
    async load({ env, names, rotation }) {
      requireSettings(env, ["SECRETS_AWS_SECRET_ID"]);
      const id = setting(env, "SECRETS_AWS_SECRET_ID");
      const region = setting(env, "SECRETS_AWS_REGION") || setting(env, "AWS_REGION");
      if (!region) throw new SecretSourceError("Set SECRETS_AWS_REGION (or AWS_REGION) to the secret's region.");
      const get = client ?? (await sdkGetSecretValue(region));

      const current = await readStage(get, id, "AWSCURRENT");
      const values = pickStrings(current, names.filter((n) => !OLD_NAMES.includes(n)), "AWSCURRENT");
      if (rotation) {
        const previous = pickStrings(await readStage(get, id, "AWSPREVIOUS", rotation), [rotation], "AWSPREVIOUS");
        if (!previous[rotation]) throw new SecretSourceError(`The AWSPREVIOUS version of the secret has no ${rotation}.`);
        values[oldName(rotation)] = previous[rotation];
      }
      return values;
    },
  };
}

/** One version of the secret, parsed. Error messages never quote the secret's text. */
async function readStage(get: GetSecretValue, id: string, stage: string, rotation?: string): Promise<Record<string, unknown>> {
  let text: string | undefined;
  try {
    text = (await get({ SecretId: id, VersionStage: stage })).SecretString;
  } catch (err) {
    throw new SecretSourceError(stageError(err, id, stage, rotation));
  }
  if (typeof text !== "string") throw new SecretSourceError(`The ${stage} version of ${id} is not text. Store a JSON object of NAME: value.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // JSON.parse's own message quotes the text, so it is not passed on.
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SecretSourceError(`The ${stage} version of ${id} is not a JSON object of NAME: value.`);
  }
  return parsed as Record<string, unknown>;
}

function stageError(err: unknown, id: string, stage: string, rotation = "FILE_MASTER_KEY"): string {
  const name = (err as { name?: string } | null)?.name ?? "Error";
  const message = err instanceof Error ? err.message : String(err);
  if (stage === "AWSPREVIOUS" && name === "ResourceNotFoundException") {
    return `${id} has no AWSPREVIOUS version. Store the new key as a new version of the secret first (docs/operations.md, "Rotating ${rotation}").`;
  }
  return `Reading the ${stage} version of ${id} failed: ${name}: ${message}`;
}

function pickStrings(secret: Record<string, unknown>, names: readonly string[], stage: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const name of names) {
    if (!Object.hasOwn(secret, name)) continue;
    const value = secret[name];
    if (typeof value !== "string") throw new SecretSourceError(`${name} in the ${stage} version of the secret must be a string.`);
    values[name] = value;
  }
  return values;
}
