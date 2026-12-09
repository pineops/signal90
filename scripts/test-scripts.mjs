// Runs the shell script tests (tests/unit/scripts, or the files given). The scripts run on Linux hosts and use
// Linux tools (flock, file modes, symlinks), so on Windows they run in WSL; elsewhere they run here.
import { spawnSync } from "node:child_process";
import { join } from "node:path";

// WSL by its full path in the Windows folder, never looked up through PATH.
const WSL = join(process.env.SystemRoot ?? String.raw`C:\Windows`, "System32", "wsl.exe");
const files = process.argv.slice(2);
const targets = files.length > 0 ? files : ["tests/unit/scripts"];

function run(command, args) {
  const r = spawnSync(command, args, { stdio: "inherit" });
  if (r.error) throw r.error;
  return r.status ?? 1;
}

if (process.platform !== "win32") {
  process.exit(run(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--project", "unit", ...targets]));
}

const distros = spawnSync(WSL, ["--list", "--quiet"], { encoding: "utf16le" });
if (distros.error || distros.status !== 0 || distros.stdout.replaceAll("\0", "").trim() === "") {
  console.error(
    [
      "The shell script tests run in WSL on Windows, and no WSL Linux is installed.",
      "Once, in PowerShell as administrator: wsl --install -d Ubuntu (then restart and create the Linux user).",
      "Then in Ubuntu: install Node.js 24, rsync and git (see CONTRIBUTING.md).",
    ].join("\n"),
  );
  process.exit(1);
}
process.exit(run(WSL, ["--cd", process.cwd(), "--exec", "bash", "-l", "scripts/test-in-wsl.sh", ...targets]));
