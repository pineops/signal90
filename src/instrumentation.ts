export async function register(): Promise<void> {
  // A positive check lets the bundler drop the Node-only import from the edge build.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { cleanEnv } = await import("./lib/env-clean");
    cleanEnv();
    const { ensureEmailSender } = await import("./bootstrap/email");
    ensureEmailSender();
    // The agency time zone from the live settings, so the first requests use it. Requests read settings and keep it
    // current; a database that is not up yet leaves the default until then.
    const { loadAgencyTimeZone } = await import("./domain/settings/time-zone");
    const { errorForLog } = await import("./lib/log-error");
    await loadAgencyTimeZone().catch((err: unknown) => console.error("Reading the agency time zone at start-up failed:", errorForLog(err)));
  }
}
