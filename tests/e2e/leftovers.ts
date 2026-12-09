/**
 * Windows only: cleaning up after an e2e server that did not stop. Windows has no SIGTERM, so when Playwright stops
 * the server there it ends the process outright and none of the server's stop handlers run; the embedded Postgres
 * (and sometimes Next) is left running, holding its port, and the next run fails with "webServer exited early".
 * So each server records its data folder and the ids of the processes it runs, and before it starts it stops what the
 * earlier run recorded on its ports (the Postgres on that data folder, those Node processes or their children; any
 * other process is left running and reported) and deletes that data folder. While it runs it also stops on 'exit',
 * SIGBREAK and when its parent process is gone (see tests/e2e/server.ts). Linux and macOS never call this.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./build-cache";

/** Ends a process and every process it started. */
export function killTree(pid: number): void {
  spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
}

/** The image name of a running process ("postgres.exe"), or null when there is none. */
function imageName(pid: number): string | null {
  const out = spawnSync("tasklist", ["/fi", `PID eq ${pid}`, "/fo", "csv", "/nh"], { encoding: "utf8" }).stdout ?? "";
  const m = /^"([^"]+)","(\d+)"/m.exec(out);
  return m && Number(m[2]) === pid ? m[1].toLowerCase() : null;
}

/** The processes listening on a TCP port, from netstat. */
function listeners(port: number): number[] {
  const out = spawnSync("netstat", ["-ano"], { encoding: "utf8" }).stdout ?? "";
  const pids = new Set<number>();
  for (const line of out.split(/\r?\n/)) {
    const [proto, local, , state, pid] = line.trim().split(/\s+/);
    if (proto === "TCP" && state === "LISTENING" && local?.endsWith(`:${port}`) && Number(pid) > 0) pids.add(Number(pid));
  }
  return [...pids];
}

/**
 * A process's parent id, when it started and its command line (forward slashes, lower case), from Windows; empty when
 * it cannot be read. The start time tells a recorded process from a later one Windows gave the same id.
 */
function processInfo(pid: number): { parent: number; started: string; cmd: string } {
  const script = `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { "$($p.ParentProcessId)"; $p.CreationDate.ToFileTimeUtc(); $p.CommandLine }`;
  const [parent = "", started = "", ...rest] = (spawnSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8" }).stdout ?? "").trim().split(/\r?\n/);
  return { parent: Number(parent) || 0, started: started.trim(), cmd: rest.join(" ").replaceAll("\\", "/").toLowerCase() };
}

/** Whether a command line names `path` itself (followed by a quote, a space or the end), not a longer path that starts with it. */
function names(cmd: string, path: string): boolean {
  let p = path.replaceAll("\\", "/").toLowerCase();
  while (p.endsWith("/")) p = p.slice(0, -1);
  // Every place the path appears, so a longer path earlier on the line does not hide the exact one.
  for (let i = cmd.indexOf(p); i >= 0; i = cmd.indexOf(p, i + 1)) {
    if (["", '"', "'", " "].includes(cmd.charAt(i + p.length))) return true;
  }
  return false;
}

/** What an earlier server recorded about itself: its Postgres data folder and the processes it started, with their start times. */
type RunRecord = { dir?: string; procs?: Array<{ pid: number; started: string }> };

/** Whether `pid` is a process the run recorded and still the same one (same start time), not a reused id. */
function recorded(run: RunRecord, pid: number): boolean {
  const entry = (run.procs ?? []).find((p) => p.pid === pid);
  return Boolean(entry?.started) && processInfo(pid).started === entry?.started;
}

/**
 * Stops a leftover `image` (postgres.exe, node.exe) listening on `port`, only when the earlier run's record proves it is
 * that run's: a Postgres whose command line names the recorded data folder, or a Node process the run recorded (or a
 * child of one). Any other process on the port is left running and reported.
 */
function freePort(port: number, image: string, run: RunRecord): void {
  for (const pid of listeners(port)) {
    const name = imageName(pid);
    const { parent, cmd } = processInfo(pid);
    const ours = image === "postgres.exe" ? Boolean(run.dir && names(cmd, run.dir)) : recorded(run, pid) || (parent > 0 && recorded(run, parent));
    if (name === image && ours) {
      console.error(`e2e server: stopping a leftover ${image} (pid ${pid}) on port ${port}`);
      killTree(pid);
    } else {
      console.error(`e2e server: port ${port} is held by ${name ?? "a process"} (pid ${pid}) these tests did not start; leaving it running`);
    }
  }
}

/** Where a running server records its data folder and process ids, one file per database port. */
const stateFile = (dbPort: number) => join(ROOT, ".local-preview", `e2e-server-${dbPort}.json`);

/** Stops what an earlier server left on these ports, and deletes the data folder it recorded. */
export function stopLeftovers(ports: { db: number; app: number; nominatim: number }): void {
  const file = stateFile(ports.db);
  let run: RunRecord = {};
  try {
    if (existsSync(file)) run = JSON.parse(readFileSync(file, "utf8")) as RunRecord;
  } catch (err) {
    console.error(`e2e server: could not read the earlier run's record: ${String(err)}`);
  }
  const { dir } = run;
  freePort(ports.db, "postgres.exe", run);
  freePort(ports.app, "node.exe", run);
  freePort(ports.nominatim, "node.exe", run);
  if (!existsSync(file)) return;
  try {
    // Retries: Windows keeps the files locked for a moment after the process ends.
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (err) {
    console.error(`e2e server: could not remove the earlier run's data folder: ${String(err)}`);
  }
  rmSync(file, { force: true });
}

/**
 * Records this server's Postgres data folder and the ids of the processes it runs (itself, which serves the fake map
 * service, and Next), for the next run to stop and delete if this one is left running. Called again as each starts.
 */
export function recordRun(dbPort: number, dir: string, pids: number[]): void {
  mkdirSync(dirname(stateFile(dbPort)), { recursive: true });
  const procs = pids.map((pid) => ({ pid, started: processInfo(pid).started }));
  writeFileSync(stateFile(dbPort), JSON.stringify({ dir, procs } satisfies RunRecord));
}

/** Synchronous, for the 'exit' handler: ends the Postgres running on `dir`, from its postmaster.pid. */
export function killPostgres(dir: string): void {
  const pidFile = join(dir, "postmaster.pid");
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8").split(/\r?\n/)[0]);
  if (pid > 0 && imageName(pid) === "postgres.exe") killTree(pid);
}
