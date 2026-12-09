import { lookupAddress } from "@/domain/vendors/geocode";
import { geocoderFor } from "@/domain/settings/map-provider";
import { getSettings } from "@/domain/settings/settings";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const dynamic = "force-dynamic";

/**
 * `?q=<address>`: the match for the address field from the agency's map provider (OpenStreetMap, or Google), for any
 * signed-in person. Answers
 * `{ data: { status, match } }`; "unavailable" means the lookup failed, is busy or the person has used this
 * minute's lookups, and the field saves anyway. Every answer comes within about 7 seconds.
 */
export const GET = apiHandler(routes["GET /geocode"], async ({ actor, query, run }) => {
  // The browser's map fell back to OpenStreetMap: so do its lookups. Never the other way.
  const provider = query.osm === "1" ? ({ kind: "osm" } as const) : geocoderFor(await run((tx) => getSettings(tx)));
  const r = await lookupAddress((query.q ?? "").slice(0, 300), { user: actor.userId, provider });
  return { status: r.status, match: r.status === "match" ? r.match : null };
});
