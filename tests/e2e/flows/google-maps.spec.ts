import type { Page } from "@playwright/test";
import { DESKTOP, agencyAt, expect, one, sql, test, type Agency, type Person } from "../fixtures";

/**
 * Owner request (2026-11-28): Google Maps as an optional map provider. An admin chooses Google and enters the keys;
 * maps, suggestions while typing and address checks then all use Google (here a fake of it, served by the e2e
 * stand-in: the suite never calls Google), with Street, Satellite and Hybrid, a draggable pin and Ctrl + wheel zoom.
 * A refused key, or no key, falls back to OpenStreetMap with a warning only staff see, and saving still works.
 * Keys are made up at runtime.
 */
test.afterEach(async ({ agency }) => {
  // Every other test expects OpenStreetMap.
  await agency.settings({ mapProvider: { provider: "osm", browserKey: "", serverKey: "" } });
});

test("Google as the map provider: maps, suggestions, pins and the fallback", async ({ agency, session }) => {
  const browserKey = `fake-browser-${agency.tag.toLowerCase()}`;
  const serverKey = `fake-server-${agency.tag.toLowerCase()}`;
  const admin = await session(agency.admin, { viewport: DESKTOP });
  for (const p of [admin]) await p.route(/tile\.openstreetmap\.org/, (r) => r.abort());

  await test.step("an admin chooses Google and enters the keys; the page shows only that they are set", async () => {
    await admin.goto("/admin/settings/map");
    const form = admin.getByRole("form", { name: "Map provider" });
    await form.getByRole("radio", { name: /^Google/ }).check();
    await form.getByLabel("Browser key").fill(browserKey);
    await form.getByLabel("Server key").fill(serverKey);
    await form.getByRole("button", { name: "Save map provider" }).click();
    await expect(admin.getByRole("status").filter({ hasText: "Maps and address checks use Google." })).toBeVisible();
    await admin.reload();
    await expect(admin.getByRole("form", { name: "Map provider" }).getByText("The browser key is set. Leave blank to keep it.")).toBeVisible();
    expect(await admin.content()).not.toContain(serverKey);
    const audit = await one<{ n: string }>("select count(*) as n from audit_log where action = 'settings.map_provider' and actor_user_id = $1", [agency.admin.id]);
    expect(Number(audit.n)).toBeGreaterThanOrEqual(1);
  });

  const vendor = await session(agency.vendorLogin, { viewport: DESKTOP });
  await vendor.route(/tile\.openstreetmap\.org/, (r) => r.abort());
  const name = `Lakeview lot ${agency.tag}`;

  await test.step("the address field suggests Google places as the vendor types; choosing one fills the address and its pin", async () => {
    await vendor.goto("/vendor/locations");
    await vendor.getByRole("button", { name: "Add a location" }).click();
    await vendor.getByLabel("Location name").fill(name);
    const field = vendor.getByRole("combobox", { name: "Address" });
    await field.pressSequentially("174 lake", { delay: 30 });
    const list = vendor.getByRole("listbox", { name: "Suggestions for Address" });
    await expect(list.getByRole("option", { name: "174 Lakeview Blvd E, Gulf Haven, FL" })).toBeVisible();
    await expect(vendor.getByText("Powered by Google")).toBeVisible();
    await field.press("ArrowDown");
    await field.press("Enter");
    await expect(field).toHaveValue("174 Lakeview Blvd E, Gulf Haven, FL 32400");
    await expect(vendor.getByText("Found on the map.")).toBeVisible();
    await expect(vendor.getByText("Address search by Google")).toBeVisible();
    await expect(vendor.getByRole("link", { name: "OpenStreetMap" })).toHaveCount(0);
    // The browser got the browser key only.
    expect(await vendor.evaluate(() => (window as unknown as { __fakeGoogle?: { key: string } }).__fakeGoogle?.key)).toBe(browserKey);
    expect(await vendor.content()).not.toContain(serverKey);
  });

  await test.step("the pin map is Google's: Street, Satellite and Hybrid, Ctrl + wheel zoom, and a draggable pin", async () => {
    const map = vendor.getByTestId("pin-map");
    await expect(map).toHaveAttribute("data-map-provider", "google");
    await expect(map.getByText(/Map data .* Google/)).toBeVisible();
    await vendor.getByRole("radio", { name: "Satellite" }).check();
    await expect(map).toHaveAttribute("data-fake-map-type", "satellite");
    await vendor.getByRole("radio", { name: "Hybrid" }).check();
    await expect(map).toHaveAttribute("data-fake-map-type", "hybrid");
    await vendor.getByRole("radio", { name: "Street" }).check();

    await map.scrollIntoViewIfNeeded();
    const zoom = async () => Number(await map.getAttribute("data-zoom"));
    const start = await zoom();
    const box = (await map.boundingBox())!;
    await vendor.mouse.move(box.x + 30, box.y + 30);
    await vendor.mouse.wheel(0, -200);
    await expect(vendor.getByTestId("wheel-hint")).toHaveAttribute("data-visible", "true");
    expect(await zoom()).toBe(start);
    await vendor.keyboard.down("Control");
    await vendor.mouse.wheel(0, -200);
    await vendor.keyboard.up("Control");
    await expect.poll(zoom).toBeGreaterThan(start);

    const pin = map.locator(".ed-gpin .ed-pin-label");
    await expect(pin).toBeVisible();
    await pin.scrollIntoViewIfNeeded();
    const at = (await pin.boundingBox())!;
    await vendor.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await vendor.mouse.down();
    await vendor.mouse.move(at.x + at.width / 2 + 50, at.y + at.height / 2 + 30, { steps: 6 });
    await vendor.mouse.up();
    await expect(vendor.getByText("Pin placed by hand. It is used instead of the address lookup.")).toBeVisible();
    await map.locator(".ed-gpin").focus();
    await vendor.keyboard.press("ArrowUp");
    await expect(vendor.getByRole("status").filter({ hasText: "Pin moved" })).toHaveCount(1);
    await vendor.screenshot({ path: "test-results/screenshots/google-address-pin-desktop.png", fullPage: true });
    await vendor.getByRole("button", { name: "Add location" }).click();
    await expect(vendor.getByRole("status").filter({ hasText: "Location added." })).toBeVisible();
    const saved = await one<{ lat: number; lng: number; geocode_source: string }>("select lat, lng, geocode_source from vendor_locations where name = $1", [name]);
    expect(saved.geocode_source).toBe("manual");
    expect(saved.lat).toBeLessThan(29.3712 + 0.01);
    expect(saved.lng).toBeGreaterThan(-82.2244);
  });

  await test.step("the Map page draws details on Google, and a pin opens the detail card with Open in Maps", async () => {
    await sql("update vendor_locations set lat = 29.3712, lng = -82.2244 where id = $1", [agency.vendor.location.id]);
    const job = await agency.detail({ title: `Gate watch ${agency.tag}`, startAt: agencyAt(3, 9) });
    const deputy = await session(agency.deputy, { viewport: DESKTOP });
    const map = deputy.getByRole("region", { name: "Map of details" });
    // Two details at one place are a number, and choosing it lists them.
    const second = await agency.detail({ title: `Lot watch ${agency.tag}`, startAt: agencyAt(4, 9) });
    await deputy.goto(`/map?f=1&q=${encodeURIComponent(agency.vendor.name)}`);
    await expect(map).toHaveAttribute("data-map-provider", "google");
    await map.getByRole("button", { name: "2 details at this place. List them" }).click();
    for (const d of [job, second]) await expect(deputy.getByTestId("map-choice").locator(`a[href="/jobs/${d.number}"]`)).toBeVisible();
    await deputy.goto(`/map?f=1&num=${job.number}`);
    const pin = map.getByRole("button", { name: new RegExp(agency.vendor.name) });
    await pin.click();
    const card = deputy.getByRole("link", { name: "View detail" });
    await expect(card).toHaveAttribute("href", `/jobs/${job.number}`);
    await expect(deputy.getByText("Open in Maps").first()).toBeVisible();
    await expect(deputy.getByText(/Google Maps did not load/)).toHaveCount(0);
  });

  await test.step("a refused browser key falls back to OpenStreetMap: staff see why, deputies just see the map", async () => {
    await agency.settings({ mapProvider: { browserKey: `bad-${browserKey}` } });
    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await coordinator.route(/tile\.openstreetmap\.org/, (r) => r.abort());
    await coordinator.goto("/map?f=1");
    await expect(coordinator.getByText(/Google Maps did not load here/)).toBeVisible();
    await expect(coordinator.locator(".leaflet-container")).toBeVisible();
    const deputy = await session(agency.deputy, { viewport: DESKTOP });
    await deputy.route(/tile\.openstreetmap\.org/, (r) => r.abort());
    await deputy.goto("/map?f=1");
    await expect(deputy.locator(".leaflet-container")).toBeVisible();
    await expect(deputy.getByText(/Google Maps did not load/)).toHaveCount(0);
  });

  await test.step("with no browser key the agency is on OpenStreetMap, staff are told, and an address still saves", async () => {
    await agency.settings({ mapProvider: { browserKey: "" } });
    await admin.goto("/admin/settings/map");
    await expect(admin.getByText(/Google Maps is chosen but has no browser key/).first()).toBeVisible();
    await vendor.goto("/vendor/locations");
    await vendor.getByRole("button", { name: "Add a location" }).click();
    await vendor.getByLabel("Location name").fill(`Typed lot ${agency.tag}`);
    await vendor.getByLabel("Address", { exact: true }).fill("1 Nowhere Lane, Pine Harbor");
    await vendor.getByLabel("Site notes").click();
    await expect(vendor.getByText("Not verified")).toBeVisible();
    await expect(vendor.getByRole("link", { name: "OpenStreetMap" })).toBeVisible();
    await vendor.getByRole("button", { name: "Add location" }).click();
    await expect(vendor.getByRole("status").filter({ hasText: "Location added." })).toBeVisible();
  });
});

/** Google on, and a vendor on Add a location with the address field ready. */
async function googleLocationForm(agency: Agency, session: (who: Person, o: { viewport: typeof DESKTOP }) => Promise<Page>) {
  await agency.settings({ mapProvider: { provider: "google", browserKey: `fake-browser-${agency.tag.toLowerCase()}`, serverKey: `fake-server-${agency.tag.toLowerCase()}` } });
  const vendor = await session(agency.vendorLogin, { viewport: DESKTOP });
  await vendor.route(/tile\.openstreetmap\.org/, (r) => r.abort());
  await vendor.goto("/vendor/locations");
  await vendor.getByRole("button", { name: "Add a location" }).click();
  await vendor.getByLabel("Location name").fill(`Race lot ${agency.tag}`);
  return { vendor, field: vendor.getByRole("combobox", { name: "Address" }), list: vendor.getByRole("listbox", { name: "Suggestions for Address" }) };
}

test("Google: a place that answers after the address was edited is dropped", async ({ agency, session }) => {
  const { vendor, field, list } = await googleLocationForm(agency, session);
  await vendor.evaluate(() => ((window as unknown as { __fakeGoogle: { placeDelayMs: number } }).__fakeGoogle.placeDelayMs = 1500));
  await field.pressSequentially("174 lake", { delay: 30 });
  await expect(list.getByRole("option").first()).toBeVisible();
  await field.press("ArrowDown");
  await field.press("Enter");
  await field.fill("99 Other Rd");
  await vendor.waitForTimeout(2000);
  await expect(field).toHaveValue("99 Other Rd");
});

test("Google: leaving the address field right after typing closes the suggestions for good", async ({ agency, session }) => {
  const { vendor, field, list } = await googleLocationForm(agency, session);
  await field.pressSequentially("174 lake", { delay: 10 });
  await vendor.getByLabel("Location name").focus();
  await vendor.waitForTimeout(800);
  await expect(list.getByRole("option")).toHaveCount(0);
});

test("Google: a pin drag the browser cancels gives the map back and moves nothing", async ({ agency, session }) => {
  const { vendor, field, list } = await googleLocationForm(agency, session);
  await field.pressSequentially("174 lake", { delay: 30 });
  await expect(list.getByRole("option").first()).toBeVisible();
  await field.press("ArrowDown");
  await field.press("Enter");
  await expect(vendor.getByText("Found on the map.")).toBeVisible();
  const map = vendor.getByTestId("pin-map");
  const pin = map.locator(".ed-gpin .ed-pin-label");
  await pin.scrollIntoViewIfNeeded();
  const at = (await pin.boundingBox())!;
  await vendor.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await vendor.mouse.down();
  await vendor.mouse.move(at.x + at.width / 2 + 40, at.y + at.height / 2 + 20, { steps: 4 });
  await expect(map).toHaveAttribute("data-fake-draggable", "false");
  await map.locator(".ed-gpin").dispatchEvent("pointercancel");
  await expect(map).toHaveAttribute("data-fake-draggable", "true");
  await vendor.mouse.up();
  await expect(vendor.getByText("Pin placed by hand. It is used instead of the address lookup.")).toHaveCount(0);
});

test("Google: the Map page keeps Satellite when the details are drawn again", async ({ agency, session }) => {
  await agency.settings({ mapProvider: { provider: "google", browserKey: `fake-browser-${agency.tag.toLowerCase()}`, serverKey: `fake-server-${agency.tag.toLowerCase()}` } });
  await sql("update vendor_locations set lat = 29.3712, lng = -82.2244 where id = $1", [agency.vendor.location.id]);
  await agency.detail({ title: `Type keep ${agency.tag}`, startAt: agencyAt(3, 9) });
  const deputy = await session(agency.deputy, { viewport: DESKTOP });
  await deputy.route(/tile\.openstreetmap\.org/, (r) => r.abort());
  await deputy.goto("/map?f=1");
  const map = deputy.getByRole("region", { name: "Map of details" });
  await expect(map).toHaveAttribute("data-map-provider", "google");
  await deputy.getByRole("radio", { name: "Satellite" }).check();
  await expect(map).toHaveAttribute("data-fake-map-type", "satellite");
  // A refresh brings the details again (new pins) without leaving the page, as new filters or data do.
  const drawn = Number(await deputy.evaluate(() => (window as unknown as { __fakeGoogle: { maps?: number } }).__fakeGoogle.maps ?? 0));
  await deputy.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
  await expect.poll(() => deputy.evaluate(() => (window as unknown as { __fakeGoogle: { maps?: number } }).__fakeGoogle.maps ?? 0)).toBeGreaterThan(drawn);
  await expect(deputy.getByRole("radio", { name: "Satellite" })).toBeChecked();
  await expect(map).toHaveAttribute("data-fake-map-type", "satellite");
});
