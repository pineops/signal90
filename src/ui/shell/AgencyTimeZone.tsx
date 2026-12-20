"use client";

import { setAgencyTimeZone } from "@/domain/time/agency-time";

/**
 * Makes the agency time zone current in the browser (and in the server render of client components) before any page
 * below it renders, so dates show in the agency's zone and the server's HTML matches the browser's first render.
 */
export function AgencyTimeZone({ zone, children }: Readonly<{ zone: string; children: React.ReactNode }>) {
  setAgencyTimeZone(zone);
  return children;
}
