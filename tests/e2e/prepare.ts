/**
 * Builds the e2e app and the template database once, before scripts/e2e-all.sh starts its lanes, so the lanes only
 * reuse them. Either is kept when it already matches the source. Uses E2E_DB_PORT for the template's few seconds.
 */
import { E2E } from "./env";
import { ensureBuild } from "./build-cache";
import { ensureTemplate } from "./template-db";

const started = Date.now();
// E2E_REUSE_BUILD=0 forces a fresh build.
process.env.E2E_REUSE_BUILD ??= "1";
await ensureTemplate(E2E.dbPort);
if (!ensureBuild({ ...process.env, ...E2E.appEnv, DATABASE_URL: E2E.databaseURL }, "inherit")) {
  console.error("next build failed");
  process.exit(1);
}
console.log(`Build and template ready in ${Math.round((Date.now() - started) / 1000)} s`);
