import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

type Service = {
  image?: string;
  command?: string[];
  deploy?: { replicas?: string };
  container_name?: string;
  ports?: string[];
  env_file?: string[];
  environment?: Record<string, string>;
  volumes?: string[];
  logging?: { driver?: string; options?: Record<string, string> };
  networks?: Record<string, { gw_priority?: number }>;
  stop_grace_period?: string;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  mem_limit?: string;
};
type Compose = {
  name: string;
  services: Record<string, Service>;
  volumes: Record<string, unknown>;
  networks: { edge: { ipam: { config: Array<{ subnet: string }> } } };
};

const compose = parse(readFileSync("docker-compose.yml", "utf8"), { merge: true }) as Compose;
const appServices = ["migrate", "web", "worker"] as const;

/** Self-hosted file storage is a folder on disk shared by the app containers; MinIO is gone. */
describe("docker-compose.yml file storage", () => {
  test("has no MinIO service, image, volume or setting", () => {
    expect(Object.keys(compose.services).sort((a, b) => a.localeCompare(b))).toEqual(["caddy", "migrate", "postgres", "web", "worker"]);
    for (const s of Object.values(compose.services)) expect(s.image ?? "").not.toMatch(/minio/i);
    expect(Object.keys(compose.volumes)).not.toContain("minio-data");
    expect(readFileSync("docker-compose.yml", "utf8")).not.toMatch(/minio|bucket/i);
    expect(readFileSync(".env.example", "utf8")).not.toMatch(/MINIO/);
  });

  test("web, the worker and migrate mount the same files folder at /data", () => {
    expect(compose.volumes).toHaveProperty("files");
    const mounts = appServices.map((name) => compose.services[name].volumes?.find((v) => v.endsWith(":/data")));
    expect(mounts[0]).toBe("${FILES_PATH:-files}:/data");
    expect(new Set(mounts).size).toBe(1);
    for (const name of appServices) expect(compose.services[name].environment?.FILES_MOUNT).toBe("/data");
  });

  test("disk storage is the default, and app.env is read after it so it can choose S3", () => {
    for (const name of appServices) {
      const s = compose.services[name];
      expect(s.env_file).toEqual(["docker/storage.env", "app.env"]);
      // environment wins over env_file, so no storage setting may be set there.
      expect(Object.keys(s.environment ?? {}).filter((k) => /^(STORAGE_|TRAINING_STORAGE|S3_|TRAINING_BUCKET)/.test(k))).toEqual([]);
    }
    const defaults = Object.fromEntries(
      readFileSync("docker/storage.env", "utf8")
        .split("\n")
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => l.split("=") as [string, string]),
    );
    expect(defaults).toEqual({ STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: "/data/live", TRAINING_STORAGE_LOCAL_DIR: "/data/training" });
  });
});

/** Several installs on one server override these in .env; unset, an existing install keeps today's values. */
describe("docker-compose.yml per-install settings", () => {
  test("the project name, image, edge subnet and TRUSTED_PROXY default to the single-install values", () => {
    expect(compose.name).toBe("${COMPOSE_PROJECT_NAME:-extra-duty}");
    for (const name of appServices) expect(compose.services[name].image).toBe("${EXTRA_DUTY_IMAGE:-extra-duty}:${EXTRA_DUTY_TAG:-latest}");
    expect(compose.networks.edge.ipam.config[0].subnet).toBe("${EDGE_SUBNET:-172.30.27.0/29}");
    // Unset, web believes the edge network, so a new EDGE_SUBNET cannot leave it trusting the old range.
    expect(compose.services.web.environment?.TRUSTED_PROXY).toBe("${TRUSTED_PROXY:-${EDGE_SUBNET:-172.30.27.0/29}}");
  });
});

/** The entry point's storage step, run with an unknown ROLE so it stops right after it. */
describe("docker-entrypoint.sh storage folders", () => {
  const run = (env: Record<string, string>) => {
    const base: NodeJS.ProcessEnv = { ...process.env, ROLE: "none" };
    for (const k of ["FILES_MOUNT", "STORAGE_DRIVER", "STORAGE_LOCAL_DIR", "TRAINING_STORAGE_LOCAL_DIR"]) delete base[k];
    return spawnSync("sh", ["scripts/docker-entrypoint.sh"], { env: { ...base, ...env }, encoding: "utf8" });
  };

  test("creates the live and training folders inside the mounted folder", () => {
    const mount = mkdtempSync(join(tmpdir(), "ed-files-"));
    const r = run({ FILES_MOUNT: mount, STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: `${mount}/live`, TRAINING_STORAGE_LOCAL_DIR: `${mount}/training` });
    expect(r.status).toBe(64); // past the storage step, refused only for the unknown role
    expect(statSync(join(mount, "live")).isDirectory()).toBe(true);
    expect(statSync(join(mount, "training")).isDirectory()).toBe(true);
  });

  test("refuses a storage folder outside the mounted folder", () => {
    const mount = mkdtempSync(join(tmpdir(), "ed-files-"));
    const r = run({ FILES_MOUNT: mount, STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: "./var/storage", TRAINING_STORAGE_LOCAL_DIR: `${mount}/training` });
    expect(r.status).toBe(78);
    expect(r.stderr).toMatch(/outside/);
  });

  test("skips the folders for S3 storage", () => {
    const r = run({ FILES_MOUNT: "/data", STORAGE_DRIVER: "s3", STORAGE_LOCAL_DIR: "/data/live" });
    expect(r.status).toBe(64);
  });
});

/** Container logs are capped so a busy install cannot fill the disk; web leaves through backend. */
describe("docker-compose.yml log limits and networks", () => {
  test.each(["postgres", "migrate", "web", "worker", "caddy"])("%s keeps at most five 10 MB log files", (name) => {
    const logging = compose.services[name].logging;
    expect(logging?.driver).toBe("json-file");
    expect(logging?.options?.["max-size"]).toBe("10m");
    expect(logging?.options?.["max-file"]).toBe("5");
  });

  test("web sends its own traffic out through backend, so the metadata block on edge touches only Caddy", () => {
    expect(compose.services.web.networks?.backend.gw_priority).toBe(1);
    expect(Object.keys(compose.services.web.networks ?? {}).sort((a, b) => a.localeCompare(b))).toEqual(["backend", "edge"]);
  });
});

/** An update or a revert recreates Postgres: it must have time to finish its shutdown checkpoint. */
describe("container privileges", () => {
  test("every service drops all capabilities, cannot gain more, and gets back only what it needs", () => {
    const added: Record<string, string[]> = {
      migrate: ["CHOWN", "DAC_OVERRIDE", "FOWNER"],
      postgres: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
      caddy: ["NET_BIND_SERVICE"],
      web: [],
      worker: [],
    };
    expect(Object.keys(compose.services).sort((a, b) => a.localeCompare(b))).toEqual(Object.keys(added).sort((a, b) => a.localeCompare(b)));
    for (const [name, s] of Object.entries(compose.services)) {
      expect(s.cap_drop, name).toEqual(["ALL"]);
      expect(s.security_opt, name).toEqual(["no-new-privileges:true"]);
      expect(s.cap_add ?? [], name).toEqual(added[name]);
      expect(s.mem_limit, name).toBeUndefined();
    }
  });

  test("the image's code belongs to root; only the files folders and Next's cache belong to the app's user", () => {
    const dockerfile = readFileSync("Dockerfile", "utf8");
    const runtime = dockerfile.slice(dockerfile.indexOf("FROM base AS runtime"));
    expect(runtime).not.toMatch(/--chown/);
    expect(runtime).toMatch(/^RUN mkdir -p \/data \/app\/var \/app\/\.next\/cache && chown node:node \/data \/app\/var \/app\/\.next\/cache$/m);
    expect(runtime).toMatch(/^USER node$/m);
  });
});

describe("docker-compose.yml Postgres shutdown", () => {
  test("Postgres gets 60 seconds to stop before Docker kills it, not Docker's default 10", () => {
    expect(compose.services.postgres.stop_grace_period).toBe("60s");
  });
});

/** WEB_PROCESSES in .env: one web container unless it says two (docs/self-hosting.md, "Two web processes"). */
describe("docker-compose.yml web processes", () => {
  test("web runs WEB_PROCESSES containers, one by default, and each is told how many there are", () => {
    const web = compose.services.web;
    expect(web.deploy?.replicas).toBe("${WEB_PROCESSES:-1}");
    // Address lookups share the provider's pace between the processes (src/domain/vendors/geocode.ts).
    expect(web.environment?.WEB_PROCESSES).toBe("${WEB_PROCESSES:-1}");
    // A fixed container name or a published port would stop Compose from starting a second one.
    expect(web).not.toHaveProperty("container_name");
    expect(web).not.toHaveProperty("ports");
    expect(compose.services.worker).not.toHaveProperty("deploy");
  });

  test("Caddy and two web containers fit in the edge network", () => {
    const prefix = Number(/\/(\d+)\}$/.exec(compose.networks.edge.ipam.config[0].subnet)![1]);
    // Less the network, gateway and broadcast addresses. Compose stops a container before it starts its replacement.
    const usable = 2 ** (32 - prefix) - 3;
    // A service lists its networks, or maps them to settings.
    const networks = (s: Service) => (Array.isArray(s.networks) ? (s.networks as string[]) : Object.keys(s.networks ?? {}));
    const onEdge = Object.keys(compose.services).filter((name) => networks(compose.services[name]).includes("edge"));
    expect(onEdge.toSorted((a, b) => a.localeCompare(b))).toEqual(["caddy", "web"]);
    const caddyAndTwoWeb = 3;
    expect(caddyAndTwoWeb).toBeLessThanOrEqual(usable);
  });
});

describe("docker-compose.yml images", () => {
  test("Caddy is a 2.x alpine tag, at least 2.11, and the shared-Caddy snippet in the docs uses the same tag", () => {
    const tag = /^caddy:2\.(\d+)(?:\.\d+)?-alpine$/.exec(compose.services.caddy.image ?? "");
    expect(tag, compose.services.caddy.image).not.toBeNull();
    expect(Number(tag![1])).toBeGreaterThanOrEqual(11);
    expect(readFileSync("docs/self-hosting.md", "utf8")).toContain(`    image: ${compose.services.caddy.image}\n    restart: unless-stopped\n    ports:\n      - "80:80"\n      - "443:443"\n      - "443:443/udp"`);
  });
});

describe(".dockerignore", () => {
  test("keeps install data, backups and local copies out of a build in the install folder", () => {
    const lines = new Set(readFileSync(".dockerignore", "utf8").split(/\r?\n/).map((l) => l.trim()));
    for (const path of [".env", ".env.*", "app.env", "app.env.*", "var", "files", "backups", "*.local", "docker-compose.override.yml", "tests/multiuser", ".claude"]) {
      expect(lines.has(path), path).toBe(true);
    }
  });
});
