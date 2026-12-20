import { agencyNotificationSettings, saveAgencyNotifications } from "@/domain/notifications/agency";
import { withLegacyStaff } from "@/domain/notifications/catalog";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

// Both replies keep a read-only `staff` value per type for callers from before the staff groups split.
export const GET = apiHandler(routes["GET /agency/notifications"], async ({ actor, run }) => ({
  channels: withLegacyStaff((await run((tx) => agencyNotificationSettings(actor, tx))).channels),
}));

export const PATCH = apiHandler(routes["PATCH /agency/notifications"], async ({ actor, body, run }) => ({
  channels: withLegacyStaff(await run((tx) => saveAgencyNotifications(actor, tx, body.channels))),
}));
