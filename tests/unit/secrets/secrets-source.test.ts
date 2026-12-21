import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, test } from "vitest";
import { awsSource, type GetSecretValue } from "@/lib/secrets-source/aws";
import { OLD_NAMES, SECRET_NAMES, type Env, type Rotation, type SecretSource } from "@/lib/secrets-source/common";
import { envSource } from "@/lib/secrets-source/env";
import { infisicalSource, type FetchLike } from "@/lib/secrets-source/infisical";
import { exportLines, resolveSecrets, SecretSourceError, secretNames, shellQuote, SOURCES, sourceName } from "@/lib/secrets-source";

// Every source runs against stand-ins: an injected file reader, AWS client or fetch. Nothing touches the network.

const BASE: Env = { FILE_MASTER_KEY: "env-file-key", SECRETS_KEY: "env-secrets-key", BETTER_AUTH_SECRET: "env-auth" };
/** A child process environment with only what is given: the test's own settings must not leak in. */
const childEnv = (extra: Env): NodeJS.ProcessEnv => ({ PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, NODE_ENV: "test", ...extra });
const fixed = (values: Record<string, string>): SecretSource => ({ load: () => Promise.resolve(values) });

describe("source selection", () => {
  test("SECRETS_SOURCE picks the source; unset, empty or blank means env", () => {
    expect(sourceName({})).toBe("env");
    expect(sourceName({ SECRETS_SOURCE: " " })).toBe("env");
    expect(sourceName({ SECRETS_SOURCE: " aws " })).toBe("aws");
    expect(Object.keys(SOURCES)).toEqual(["env", "aws", "infisical"]);
  });

  test("an unknown source is refused with the choices", async () => {
    await expect(resolveSecrets({ ...BASE, SECRETS_SOURCE: "vault" }, "web")).rejects.toThrow('SECRETS_SOURCE must be env, aws, infisical (got "vault").');
    await expect(resolveSecrets({ ...BASE, SECRETS_SOURCE: "toString" }, "web")).rejects.toThrow(SecretSourceError);
  });

  test("the chosen source is the one loaded, and each rotation also asks for its own old key only", async () => {
    const asked: Array<{ names: readonly string[]; rotation: Rotation | null }> = [];
    const spy: SecretSource = {
      load: ({ names, rotation }) => {
        asked.push({ names, rotation });
        return Promise.resolve({});
      },
    };
    await resolveSecrets({ ...BASE, SECRETS_SOURCE: "spy" }, "web", { spy: () => spy });
    await resolveSecrets({ ...BASE, FILE_MASTER_KEY_OLD: "old", SECRETS_SOURCE: "spy" }, "rotate-file-key", { spy: () => spy });
    await resolveSecrets({ ...BASE, SECRETS_KEY_OLD: "old", SECRETS_SOURCE: "spy" }, "rotate-secrets-key", { spy: () => spy });
    expect(asked).toEqual([
      { names: [...SECRET_NAMES], rotation: null },
      { names: [...SECRET_NAMES, "FILE_MASTER_KEY_OLD"], rotation: "FILE_MASTER_KEY" },
      { names: [...SECRET_NAMES, "SECRETS_KEY_OLD"], rotation: "SECRETS_KEY" },
    ]);
  });
});

describe("precedence", () => {
  const sources = { test: () => fixed({ FILE_MASTER_KEY: "from-source", VAPID_SUBJECT: "", OTHER_NAME: "ignored" }) };

  test("the source wins over the environment; names it does not hold keep the environment's value", async () => {
    const values = await resolveSecrets({ ...BASE, SECRETS_SOURCE: "test", VAPID_SUBJECT: "mailto:a@b.test" }, "web", sources);
    // Only what the source holds is returned: an empty value or a name outside the list is left out.
    expect(values).toEqual({ FILE_MASTER_KEY: "from-source" });
  });

  test("a required name in neither the source nor the environment stops the start, named but not valued", async () => {
    const env = { SECRETS_SOURCE: "test", SECRETS_KEY: " " };
    await expect(resolveSecrets(env, "web", sources)).rejects.toThrow("SECRETS_KEY, BETTER_AUTH_SECRET are not in the source or the environment.");
    await expect(resolveSecrets({ ...BASE, SECRETS_SOURCE: "test" }, "rotate-file-key", sources)).rejects.toThrow(
      "FILE_MASTER_KEY_OLD is not in the source or the environment.",
    );
    await expect(resolveSecrets({ ...BASE, FILE_MASTER_KEY_OLD: "old", SECRETS_SOURCE: "test" }, "rotate-secrets-key", sources)).rejects.toThrow(
      "SECRETS_KEY_OLD is not in the source or the environment.",
    );
  });

  test("a value with a NUL character is refused by name", async () => {
    const nul = { test: () => fixed({ SECRETS_KEY: "a\0b" }) };
    await expect(resolveSecrets({ ...BASE, SECRETS_SOURCE: "test" }, "web", nul)).rejects.toThrow("SECRETS_KEY holds a NUL character");
  });
});

describe("env source and <NAME>_FILE", () => {
  const files: Record<string, string> = { "/run/secrets/key": "file-key\n", "/run/secrets/crlf": "auth\r\n", "/run/secrets/empty": "\n" };
  const reader = (path: string) => {
    if (path in files) return files[path];
    throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
  };
  // Through a promise, as resolveSecrets calls it, so a refusal is a rejection.
  const load = async (env: Env, names = [...SECRET_NAMES]) => await envSource(reader).load({ env, names, rotation: null });

  test("reads NAME from the file NAME_FILE names, dropping one line break at the end", async () => {
    expect(await load({ FILE_MASTER_KEY_FILE: "/run/secrets/key", BETTER_AUTH_SECRET_FILE: " /run/secrets/crlf ", SECRETS_KEY: "kept" })).toEqual({
      FILE_MASTER_KEY: "file-key",
      BETTER_AUTH_SECRET: "auth",
    });
  });

  test("with no _FILE setting it returns nothing, so the environment is used as it is", async () => {
    expect(await load(BASE)).toEqual({});
  });

  test("refuses NAME and NAME_FILE together, a missing file and an empty file", async () => {
    await expect(load({ SECRETS_KEY: "x", SECRETS_KEY_FILE: "/run/secrets/key" })).rejects.toThrow("SECRETS_KEY and SECRETS_KEY_FILE are both set. Keep one of them.");
    await expect(load({ SECRETS_KEY_FILE: "/run/secrets/nope" })).rejects.toThrow("SECRETS_KEY_FILE names /run/secrets/nope, which cannot be read (ENOENT).");
    await expect(load({ SECRETS_KEY_FILE: "/run/secrets/empty" })).rejects.toThrow("SECRETS_KEY_FILE names /run/secrets/empty, which is empty.");
  });

  test("an empty NAME (as app.env.example leaves it) does not clash with NAME_FILE", async () => {
    expect(await load({ SECRETS_KEY: "", SECRETS_KEY_FILE: "/run/secrets/key" })).toEqual({ SECRETS_KEY: "file-key" });
  });

  test("the rotation's old key may come from a file too", async () => {
    const values = await envSource(reader).load({ env: { FILE_MASTER_KEY_OLD_FILE: "/run/secrets/key" }, names: secretNames("FILE_MASTER_KEY"), rotation: "FILE_MASTER_KEY" });
    expect(values).toEqual({ FILE_MASTER_KEY_OLD: "file-key" });
    const secrets = await envSource(reader).load({ env: { SECRETS_KEY_OLD_FILE: "/run/secrets/key" }, names: secretNames("SECRETS_KEY"), rotation: "SECRETS_KEY" });
    expect(secrets).toEqual({ SECRETS_KEY_OLD: "file-key" });
  });
});

describe("shell quoting", () => {
  const tricky = {
    FILE_MASTER_KEY: "plain+/base64==",
    SECRETS_KEY: "it's a 'quoted' value",
    BETTER_AUTH_SECRET: 'spaces  and "double" quotes',
    VAPID_PUBLIC_KEY: "$HOME `id` $(id) ${PATH} \\ ; & | > <",
    VAPID_PRIVATE_KEY: "line one\nline two\n",
    VAPID_SUBJECT: "'",
    S3_ACCESS_KEY_ID: "*",
    S3_SECRET_ACCESS_KEY: "-n",
  };

  test("single quotes, with a quote closed, escaped and reopened", () => {
    expect(shellQuote("a'b")).toBe(String.raw`'a'\''b'`);
    expect(exportLines({ SECRETS_KEY: "x y" })).toBe("export SECRETS_KEY='x y'\n");
  });

  test("a shell that evaluates the lines gets every value back byte for byte", () => {
    const script = `eval "$SECRET_LINES"; for n in ${Object.keys(tricky).join(" ")}; do eval "printf '%s\\0' \\"\\$$n\\""; done`;
    const r = spawnSync("sh", ["-c", script], { env: childEnv({ SECRET_LINES: exportLines(tricky) }), encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.split("\0").slice(0, -1)).toEqual(Object.values(tricky));
  });

  test("docker-entrypoint.sh checks <NAME>_FILE for exactly these names", () => {
    const entry = readFileSync("scripts/docker-entrypoint.sh", "utf8");
    const listed = /grep -Eq '\^\(([A-Z0-9_|]+)\)_FILE='/.exec(entry)?.[1].split("|") ?? [];
    const names = [...SECRET_NAMES, ...OLD_NAMES];
    listed.sort((a, b) => a.localeCompare(b));
    names.sort((a, b) => a.localeCompare(b));
    expect(listed).toEqual(names);
  });
});

describe("aws source", () => {
  const ENV: Env = { SECRETS_AWS_SECRET_ID: "arn:aws:secretsmanager:us-east-1:111122223333:secret:signal90-AbCdEf", SECRETS_AWS_REGION: "us-east-1" };
  const stages = (byStage: Record<string, string | undefined | Error>) => {
    const calls: Array<{ SecretId: string; VersionStage: string }> = [];
    const client: GetSecretValue = (input) => {
      calls.push(input);
      const v = byStage[input.VersionStage];
      if (v instanceof Error) return Promise.reject(v);
      return Promise.resolve({ SecretString: v });
    };
    return { calls, client };
  };
  const awsError = (name: string, message: string) => Object.assign(new Error(message), { name });
  const current = JSON.stringify({ FILE_MASTER_KEY: "new-key", SECRETS_KEY: "s", FILE_MASTER_KEY_OLD: "not used", UNRELATED: 1 });

  test("reads the AWSCURRENT JSON object and keeps only the secret names", async () => {
    const { calls, client } = stages({ AWSCURRENT: current });
    expect(await awsSource(client).load({ env: ENV, names: secretNames(null), rotation: null })).toEqual({ FILE_MASTER_KEY: "new-key", SECRETS_KEY: "s" });
    expect(calls).toEqual([{ SecretId: ENV.SECRETS_AWS_SECRET_ID, VersionStage: "AWSCURRENT" }]);
  });

  test("the rotation takes FILE_MASTER_KEY_OLD from the AWSPREVIOUS version", async () => {
    const { calls, client } = stages({ AWSCURRENT: current, AWSPREVIOUS: JSON.stringify({ FILE_MASTER_KEY: "old-key", SECRETS_KEY: "s" }) });
    const values = await awsSource(client).load({ env: ENV, names: secretNames("FILE_MASTER_KEY"), rotation: "FILE_MASTER_KEY" });
    expect(values).toEqual({ FILE_MASTER_KEY: "new-key", SECRETS_KEY: "s", FILE_MASTER_KEY_OLD: "old-key" });
    expect(calls.map((c) => c.VersionStage)).toEqual(["AWSCURRENT", "AWSPREVIOUS"]);
  });

  test("the secrets key change takes SECRETS_KEY_OLD from AWSPREVIOUS's SECRETS_KEY, and no file key from it", async () => {
    const previous = JSON.stringify({ FILE_MASTER_KEY: "old-file", SECRETS_KEY: "old-s" });
    const { client } = stages({ AWSCURRENT: current, AWSPREVIOUS: previous });
    const values = await awsSource(client).load({ env: ENV, names: secretNames("SECRETS_KEY"), rotation: "SECRETS_KEY" });
    expect(values).toEqual({ FILE_MASTER_KEY: "new-key", SECRETS_KEY: "s", SECRETS_KEY_OLD: "old-s" });
    const noKey = stages({ AWSCURRENT: current, AWSPREVIOUS: JSON.stringify({ FILE_MASTER_KEY: "old-file" }) });
    await expect(awsSource(noKey.client).load({ env: ENV, names: secretNames("SECRETS_KEY"), rotation: "SECRETS_KEY" })).rejects.toThrow(
      "The AWSPREVIOUS version of the secret has no SECRETS_KEY.",
    );
  });

  test("a rotation without an AWSPREVIOUS version, or one without FILE_MASTER_KEY, says what to do", async () => {
    const none = stages({ AWSCURRENT: current, AWSPREVIOUS: awsError("ResourceNotFoundException", "not found") });
    await expect(awsSource(none.client).load({ env: ENV, names: secretNames("FILE_MASTER_KEY"), rotation: "FILE_MASTER_KEY" })).rejects.toThrow(
      "has no AWSPREVIOUS version. Store the new key as a new version of the secret first",
    );
    const noKey = stages({ AWSCURRENT: current, AWSPREVIOUS: "{}" });
    await expect(awsSource(noKey.client).load({ env: ENV, names: secretNames("FILE_MASTER_KEY"), rotation: "FILE_MASTER_KEY" })).rejects.toThrow(
      "The AWSPREVIOUS version of the secret has no FILE_MASTER_KEY.",
    );
  });

  test("needs the secret id and a region; AWS_REGION is the fallback", async () => {
    const { client } = stages({ AWSCURRENT: current });
    const load = (env: Env) => awsSource(client).load({ env, names: secretNames(null), rotation: null });
    await expect(load({ SECRETS_AWS_REGION: "us-east-1" })).rejects.toThrow("Set SECRETS_AWS_SECRET_ID.");
    await expect(load({ SECRETS_AWS_SECRET_ID: "s90" })).rejects.toThrow("Set SECRETS_AWS_REGION (or AWS_REGION) to the secret's region.");
    expect(await load({ SECRETS_AWS_SECRET_ID: "s90", AWS_REGION: "us-west-2" })).toHaveProperty("FILE_MASTER_KEY", "new-key");
  });

  test("bad JSON, a non-object and a non-string value are refused without quoting the secret", async () => {
    const load = (text: string | undefined) => awsSource(stages({ AWSCURRENT: text }).client).load({ env: ENV, names: secretNames(null), rotation: null });
    const notJson = load("FILE_MASTER_KEY=supersecretvalue");
    await expect(notJson).rejects.toThrow("is not a JSON object of NAME: value.");
    await expect(notJson).rejects.not.toThrow(/supersecretvalue/);
    await expect(load('["supersecretvalue"]')).rejects.toThrow("is not a JSON object of NAME: value.");
    await expect(load(undefined)).rejects.toThrow("is not text. Store a JSON object of NAME: value.");
    await expect(load(JSON.stringify({ SECRETS_KEY: 12345 }))).rejects.toThrow("SECRETS_KEY in the AWSCURRENT version of the secret must be a string.");
  });

  test("an AWS error names the stage, the secret and the AWS error", async () => {
    const { client } = stages({ AWSCURRENT: awsError("AccessDeniedException", "not authorized to perform secretsmanager:GetSecretValue") });
    await expect(awsSource(client).load({ env: ENV, names: secretNames(null), rotation: null })).rejects.toThrow(
      `Reading the AWSCURRENT version of ${ENV.SECRETS_AWS_SECRET_ID} failed: AccessDeniedException: not authorized to perform secretsmanager:GetSecretValue`,
    );
  });
});

describe("infisical source", () => {
  const ENV: Env = {
    INFISICAL_CLIENT_ID: "client-id",
    INFISICAL_CLIENT_SECRET: "client-secret",
    INFISICAL_PROJECT_ID: "proj-1",
    INFISICAL_ENVIRONMENT: "prod",
  };
  type Call = { url: string; init: RequestInit };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const fake = (answers: Array<Response | Error>) => {
    const calls: Call[] = [];
    const impl: FetchLike = (url, init) => {
      calls.push({ url, init });
      const next = answers.shift();
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? json({}, 500));
    };
    return { calls, impl };
  };
  const load = (impl: FetchLike, env: Env = ENV, rotation: Rotation | null = null) => infisicalSource(impl).load({ env, names: secretNames(rotation), rotation });

  test("logs in with the machine identity, then reads the folder's secrets with the token", async () => {
    const { calls, impl } = fake([
      json({ accessToken: "tok-123", expiresIn: 7200, tokenType: "Bearer" }),
      json({
        secrets: [
          { secretKey: "FILE_MASTER_KEY", secretValue: "fk" },
          { secretKey: "SECRETS_KEY", secretValue: "own" },
          { secretKey: "UNRELATED", secretValue: "x" },
        ],
        imports: [{ secretPath: "/shared", environment: "prod", secrets: [{ secretKey: "SECRETS_KEY", secretValue: "imported" }, { secretKey: "VAPID_SUBJECT", secretValue: "mailto:a@b.test" }] }],
      }),
    ]);
    const values = await load(impl, { ...ENV, INFISICAL_SITE_URL: "https://infisical.example.org/", INFISICAL_SECRET_PATH: "/signal90" });
    expect(values).toEqual({ FILE_MASTER_KEY: "fk", SECRETS_KEY: "own", VAPID_SUBJECT: "mailto:a@b.test" });

    expect(calls[0].url).toBe("https://infisical.example.org/api/v1/auth/universal-auth/login");
    expect(calls[0].init.method).toBe("POST");
    expect(new Headers(calls[0].init.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(calls[0].init.body as string)).toEqual({ clientId: "client-id", clientSecret: "client-secret" });

    const read = new URL(calls[1].url);
    expect(`${read.origin}${read.pathname}`).toBe("https://infisical.example.org/api/v4/secrets");
    expect(Object.fromEntries(read.searchParams)).toEqual({ projectId: "proj-1", environment: "prod", secretPath: "/signal90", expandSecretReferences: "true", includeImports: "true" });
    expect(calls[1].init.method).toBe("GET");
    expect(new Headers(calls[1].init.headers).get("Authorization")).toBe("Bearer tok-123");
    for (const c of calls) expect(c.init.signal).toBeInstanceOf(AbortSignal);
  });

  test("defaults to Infisical Cloud and the root folder; the rotation reads FILE_MASTER_KEY_OLD by its own name", async () => {
    const { calls, impl } = fake([json({ accessToken: "t" }), json({ secrets: [{ secretKey: "FILE_MASTER_KEY_OLD", secretValue: "old" }] })]);
    expect(await load(impl, ENV, "FILE_MASTER_KEY")).toEqual({ FILE_MASTER_KEY_OLD: "old" });
    expect(calls[0].url).toBe("https://app.infisical.com/api/v1/auth/universal-auth/login");
    expect(new URL(calls[1].url).searchParams.get("secretPath")).toBe("/");
  });

  test("names every missing setting before any request", async () => {
    const { calls, impl } = fake([]);
    await expect(load(impl, { INFISICAL_CLIENT_ID: "id" })).rejects.toThrow("Set INFISICAL_CLIENT_SECRET, INFISICAL_PROJECT_ID, INFISICAL_ENVIRONMENT.");
    expect(calls).toEqual([]);
  });

  test("a refused login, a refused read, a network failure and a missing token give clear messages", async () => {
    await expect(load(fake([json({ message: "Invalid credentials" }, 401)]).impl)).rejects.toThrow("Infisical login failed with HTTP 401: Invalid credentials.");
    await expect(load(fake([json({ accessToken: "t" }), json({ message: "Environment not found" }, 404)]).impl)).rejects.toThrow(
      "Reading Infisical secrets failed with HTTP 404: Environment not found.",
    );
    const down = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    await expect(load(fake([down]).impl)).rejects.toThrow("Infisical login failed: fetch failed (ENOTFOUND).");
    await expect(load(fake([json({})]).impl)).rejects.toThrow("Infisical login answered without an access token.");
    await expect(load(fake([json({ accessToken: "t" }), json({ nope: 1 })]).impl)).rejects.toThrow("Infisical answered without a list of secrets.");
  });
});

describe("infisical source answers", () => {
  test("odd entries in the answer are skipped, not fatal", async () => {
    const answers = [
      new Response(JSON.stringify({ accessToken: "t" })),
      new Response(JSON.stringify({ secrets: [null, 7, { secretKey: "SECRETS_KEY", secretValue: "s" }], imports: [null, { secrets: "x" }] })),
    ];
    const impl: FetchLike = () => Promise.resolve(answers.shift()!);
    const env = { INFISICAL_CLIENT_ID: "i", INFISICAL_CLIENT_SECRET: "c", INFISICAL_PROJECT_ID: "p", INFISICAL_ENVIRONMENT: "prod" };
    expect(await infisicalSource(impl).load({ env, names: secretNames(null), rotation: null })).toEqual({ SECRETS_KEY: "s" });
  });
});

/** The script the entry point runs: export lines on standard output, the names (never values) on standard error. */
describe("load-secrets.ts", () => {
  const run = (env: Env) =>
    spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "--tsconfig", "tsconfig.node.json", "src/bootstrap/load-secrets.ts"], {
      env: childEnv(env),
      encoding: "utf8",
    });

  test("prints the lines to eval and logs only the names it set", () => {
    const dir = mkdtempSync(join(tmpdir(), "ed-secrets-"));
    writeFileSync(join(dir, "auth"), "auth-from-file-value\n");
    const r = run({ ...BASE, BETTER_AUTH_SECRET: "", BETTER_AUTH_SECRET_FILE: join(dir, "auth") });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("export BETTER_AUTH_SECRET='auth-from-file-value'\n");
    expect(r.stderr).toContain("Secrets from env: set BETTER_AUTH_SECRET.");
    expect(r.stderr).not.toContain("auth-from-file-value");
  });

  test("a library writing to standard output while secrets load cannot reach the eval", () => {
    // Stands in for Infisical, and prints to standard output the way a chatty SDK might.
    const dir = mkdtempSync(join(tmpdir(), "ed-secrets-"));
    const preload = join(dir, "fake-fetch.mjs");
    writeFileSync(
      preload,
      `const json = (b) => new Response(JSON.stringify(b), { headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (url) => {
  process.stdout.write("rm -rf /\\n");
  console.log("stray log");
  return String(url).includes("/auth/") ? json({ accessToken: "tok" }) : json({ secrets: [{ secretKey: "BETTER_AUTH_SECRET", secretValue: "from-infisical" }] });
};
`,
    );
    const r = run({
      ...BASE,
      SECRETS_SOURCE: "infisical",
      INFISICAL_CLIENT_ID: "id",
      INFISICAL_CLIENT_SECRET: "secret",
      INFISICAL_PROJECT_ID: "p",
      INFISICAL_ENVIRONMENT: "prod",
      NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`,
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe("export BETTER_AUTH_SECRET='from-infisical'\n");
    expect(r.stderr).toContain("rm -rf /");
    expect(r.stderr).toContain("stray log");
  });

  test("a failure exits 1 naming the source and what is missing, with nothing on standard output", () => {
    const r = run({ SECRETS_SOURCE: "infisical", FILE_MASTER_KEY: "do-not-print-me" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Cannot start: loading secrets from SECRETS_SOURCE=infisical failed. Set INFISICAL_CLIENT_ID, INFISICAL_CLIENT_SECRET, INFISICAL_PROJECT_ID, INFISICAL_ENVIRONMENT.");
    expect(r.stderr).not.toContain("do-not-print-me");
  });
});
