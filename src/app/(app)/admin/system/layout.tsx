import { agencySettingsActor, systemActor } from "../_admin/session";

/** System screens: admins only. Assistant coordinators and coordinators get 403, each with their own wording. */
export default async function SystemLayout({ children }: { children: React.ReactNode }) {
  await agencySettingsActor();
  await systemActor();
  return children;
}
