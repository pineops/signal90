import { ipBanApplies, ipBanKey } from "@/domain/auth/ip-key";

const MONO = "[font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace]";

/**
 * The admin's own address as the sign-in limits see it, keyed as the list shows it. A private or local one means the
 * ban is off for it, usually because a proxy in front of Signal 90 is not trusted.
 */
export function YourAddress({ address }: Readonly<{ address: string }>) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="m-0">
        Your address as Signal 90 sees it: <span className={`font-semibold text-ink ${MONO}`}>{ipBanKey(address)}</span>
      </p>
      {!ipBanApplies(address) && (
        <p className="m-0 text-muted">
          This is a private or local address, so the ban is off for it. If people reach Signal 90 from the internet, check CADDY_TRUSTED_PROXIES and TRUSTED_PROXY.
        </p>
      )}
    </div>
  );
}
