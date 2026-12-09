import { agencyTimeZone } from "./agency-time";

/** A US time zone an agency can choose: its IANA name, a short name for text ("Central") and its label in the list. */
export type UsTimeZone = { zone: string; name: string; label: string };

/** The time zones offered under Admin, Agency profile: the states first, then the territories. */
export const US_TIME_ZONES: readonly UsTimeZone[] = [
  { zone: "America/New_York", name: "Eastern", label: "Eastern" },
  { zone: "America/Chicago", name: "Central", label: "Central" },
  { zone: "America/Denver", name: "Mountain", label: "Mountain" },
  { zone: "America/Phoenix", name: "Arizona", label: "Arizona (Mountain, no daylight saving time)" },
  { zone: "America/Los_Angeles", name: "Pacific", label: "Pacific" },
  { zone: "America/Anchorage", name: "Alaska", label: "Alaska" },
  { zone: "Pacific/Honolulu", name: "Hawaii", label: "Hawaii" },
  { zone: "America/Puerto_Rico", name: "Atlantic", label: "Atlantic (Puerto Rico and U.S. Virgin Islands)" },
  { zone: "Pacific/Guam", name: "Chamorro", label: "Chamorro (Guam and Northern Mariana Islands)" },
  { zone: "Pacific/Pago_Pago", name: "Samoa", label: "Samoa (American Samoa)" },
];

/** A zone's short name for text, "Central" for America/Chicago; a zone not in the list shows its IANA name. */
export function timeZoneName(zone: string): string {
  return US_TIME_ZONES.find((z) => z.zone === zone)?.name ?? zone;
}

/** The agency time zone's short name, for text such as "Times are Central." */
export const agencyZoneName = () => timeZoneName(agencyTimeZone());

/** The list's choices as [value, label] pairs, with `current` added when it is not one of them (set through the API). */
export function timeZoneOptions(current: string): Array<[string, string]> {
  const options: Array<[string, string]> = US_TIME_ZONES.map((z) => [z.zone, `${z.label} (${z.zone})`]);
  return US_TIME_ZONES.some((z) => z.zone === current) ? options : [...options, [current, current]];
}
