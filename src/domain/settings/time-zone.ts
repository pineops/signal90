import { runnerFor } from "@/db/client";
import { agencyTimeZone } from "../time/agency-time";
import { getSettings } from "./settings";

/**
 * Reads the live settings, which makes their time zone the agency time zone for this process, and returns it. For
 * start-up (web, worker, release) and the worker's ticks; requests keep it current through their own settings reads.
 */
export async function loadAgencyTimeZone(): Promise<string> {
  await runnerFor("live")((tx) => getSettings(tx));
  return agencyTimeZone();
}
