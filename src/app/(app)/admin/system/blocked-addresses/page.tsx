import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { loadShell } from "@/ui/shell/load-shell";
import { withTx } from "@/ui/shell/request";
import { listIpBlocks } from "@/domain/auth/ip-block";
import { ipBanApplies, ipBanKey } from "@/domain/auth/ip-key";
import { listTrustedAddresses } from "@/domain/auth/trusted-address";
import { waitText } from "@/domain/auth/wait-text";
import { signInClientAddress } from "@/lib/auth";
import { PageTitle } from "../../../_personnel/TabLinks";
import { dateTime, plural } from "../../../_personnel/format";
import { systemActor } from "../../_admin/session";
import { BlockList, type BlockRow } from "./BlockList";
import { TrustedList, type TrustedRow } from "./TrustedList";
import { YourAddress } from "./YourAddress";

export const metadata: Metadata = { title: "Blocked addresses" };

/** "12 minutes", or "23 hours 5 minutes" past the first hour. */
function timeLeft(ms: number): string {
  if (ms < 3_600_000) return waitText(ms);
  const minutes = Math.ceil(ms / 60_000);
  const hours = plural(Math.floor(minutes / 60), "hour");
  return minutes % 60 ? `${hours} ${plural(minutes % 60, "minute")}` : hours;
}

/**
 * Admins only: addresses blocked after failed sign-ins, with time left, and a Lift button for each; and the admin's
 * own address as the sign-in limits see it, to confirm the proxies pass the real one on; and the trusted office
 * addresses the block skips, with a form to add one.
 */
export default async function BlockedAddressesPage() {
  const actor = await systemActor();
  // Blocks apply to live sign-ins: training has none to show, and a practice admin does not lift live ones.
  if ((await loadShell())?.mode === "training") {
    return (
      <div className="flex flex-col gap-4.5">
        <p className="m-0 text-sm">
          <Link href="/admin/system">System</Link>
        </p>
        <PageTitle sub="Blocked addresses apply to live sign-ins. Leave training to see or lift them, or to change the trusted office addresses.">Blocked addresses</PageTitle>
      </div>
    );
  }
  const now = new Date();
  const rows: BlockRow[] = (await withTx((tx) => listIpBlocks(actor, tx, now))).map((b) => ({
    id: b.id,
    address: b.address,
    times: b.level,
    started: dateTime(b.startedAt),
    left: timeLeft(b.blockedUntil.getTime() - now.getTime()),
    until: dateTime(b.blockedUntil),
  }));
  const trusted: TrustedRow[] = (await withTx((tx) => listTrustedAddresses(actor, tx))).map((t) => ({
    id: t.id,
    network: t.network,
    label: t.label,
    added: dateTime(t.createdAt),
  }));
  const address = await signInClientAddress(await headers());
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/admin/system">System</Link>
      </p>
      <PageTitle sub="An address with 15 failed sign-ins in 15 minutes, across all accounts, cannot sign in for 15 minutes. If it happens again within a day, 1 hour, then 24 hours. Admins only.">
        Blocked addresses
      </PageTitle>
      <YourAddress address={address} />
      <BlockList rows={rows} />
      <TrustedList rows={trusted} mine={ipBanApplies(address) ? ipBanKey(address) : null} />
    </div>
  );
}
