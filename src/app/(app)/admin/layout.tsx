import { StatusProvider } from "../coordinate/_coordinator/status";
import { managementActor } from "./_admin/session";

/** Every Management screen: staff only, with one shared status line. Agency-wide pages also call agencySettingsActor. */
export default async function ManagementLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  await managementActor();
  return <StatusProvider>{children}</StatusProvider>;
}
