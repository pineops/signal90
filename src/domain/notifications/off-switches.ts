import { STAFF_GROUPS, type AgencyChannels } from "./catalog";

const STAFF = new Set<string>(STAFF_GROUPS);

/**
 * How many switches the agency has turned off, as the Management tile counts them: one per type, group and channel,
 * except that the staff groups count once per type and channel when any of them is off. Migration 0069 copied each
 * 0.18 "Coordinators and admins" switch to the three staff groups, so one switch turned off before still counts once.
 */
export function offSwitchCount(channels: AgencyChannels): number {
  const off = new Set<string>();
  for (const [type, groups] of Object.entries(channels)) {
    for (const [group, byChannel] of Object.entries(groups ?? {})) {
      for (const [channel, on] of Object.entries(byChannel ?? {})) {
        if (on === false) off.add(`${type} ${STAFF.has(group) ? "staff" : group} ${channel}`);
      }
    }
  }
  return off.size;
}
