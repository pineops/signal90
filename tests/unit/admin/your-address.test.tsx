import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { YourAddress } from "@/app/(app)/admin/system/blocked-addresses/YourAddress";

/** The text a reader sees: the markup without its tags. */
const render = (address: string) =>
  renderToStaticMarkup(<YourAddress address={address} />)
    .split("<")
    .map((part) => part.slice(part.indexOf(">") + 1))
    .join("");
const OFF = "This is a private or local address, so the ban is off for it. If people reach Signal 90 from the internet, check CADDY_TRUSTED_PROXIES and TRUSTED_PROXY.";

test("Blocked addresses shows the admin's own address as the sign-in limits see it", () => {
  const text = render("203.0.113.9");
  expect(text).toContain("Your address as Signal 90 sees it: 203.0.113.9");
  expect(text).not.toContain("ban is off");
});

test("an IPv6 address shows as its /64 network, the way the list shows a block", () => {
  expect(render("2001:0db8:0001:0002:0000:0000:0000:0000")).toContain("Your address as Signal 90 sees it: 2001:db8:1:2::/64");
});

test("a private or local address, or none, says the ban is off and which settings to check", () => {
  for (const address of ["172.30.27.2", "192.168.1.20", "127.0.0.1", "unknown"]) {
    const text = render(address);
    expect(text, address).toContain(`Your address as Signal 90 sees it: ${address}`);
    expect(text, address).toContain(OFF);
  }
});
