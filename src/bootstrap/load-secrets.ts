/**
 * Run by docker-entrypoint.sh before each role starts, when SECRETS_SOURCE is not env or a <NAME>_FILE setting is
 * present. Prints `export NAME='value'` lines on standard output for the entry point to eval; everything else goes to
 * standard error. Values stay in memory: nothing is written to disk and no value is ever logged. On any problem it
 * names the source and the settings or secret names involved, and exits 1 so the container does not start.
 */
import { exportLines, resolveSecrets, sourceName } from "../lib/secrets-source";

// Standard output carries only the export lines: every other write to it, by this script or a library, goes to
// standard error, so nothing else can reach the entry point's eval.
const writeLines = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

const source = sourceName(process.env);
try {
  const values = await resolveSecrets(process.env, process.env.ROLE?.trim() || "web");
  const names = Object.keys(values);
  console.error(names.length > 0 ? `Secrets from ${source}: set ${names.join(", ")}.` : `Secrets from ${source}: none set; the environment's values are used.`);
  // Exit once the lines are written: an SDK or fetch connection kept open must not hold the start.
  writeLines(exportLines(values), () => process.exit(0));
} catch (err) {
  console.error(`Cannot start: loading secrets from SECRETS_SOURCE=${source} failed. ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
