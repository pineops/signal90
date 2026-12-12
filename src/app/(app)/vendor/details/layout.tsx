import { StatusProvider } from "../../coordinate/_coordinator/status";

/** A vendor's detail pages: one status line for Cancel this and later dates, kept after the form closes. */
export default function VendorDetailsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <StatusProvider>{children}</StatusProvider>;
}
