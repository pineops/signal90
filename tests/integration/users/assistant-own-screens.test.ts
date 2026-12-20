import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { assignments, files, invoices, qualificationRequests, qualifications, userQualifications, users, w9s } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { flagRecord } from "@/domain/admin/views";
import { createInvoice } from "@/domain/invoices/invoices";
import { formatInvoiceNumber } from "@/domain/links";
import { getSettings } from "@/domain/settings/settings";
import { updateOwnContact } from "@/domain/users/contact";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Owner decision 10: on their own record an assistant coordinator is treated as a deputy, and the server refuses the
 * staff actions there. The screens leave those controls out and say who does it instead; coordinators keep them.
 */
const session = vi.hoisted(() => ({
  actor: null as unknown as Actor,
  run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
}));
vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve({ actor: session.actor, profile: { name: "Pat Example" } }) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  forbidden: vi.fn(),
  notFound: () => {
    throw new Error("not found");
  },
}));

// Edit account opens on a click: its rank choices are shown here as a marker, so the page can be checked statically.
vi.mock("@/app/(app)/admin/users/UserActions", async (load) => {
  const { createElement } = await import("react");
  const actual = await load<typeof import("@/app/(app)/admin/users/UserActions")>();
  return { ...actual, EditAccount: ({ ranks }: { ranks: unknown[] | null }) => createElement("span", { "data-edit-account-ranks": ranks ? "picker" : "none" }) };
});

const { default: InvoicePage } = await import("@/app/(app)/invoices/[id]/page");
const { default: PaymentsPage } = await import("@/app/(app)/coordinate/payments/page");
const { default: UserPage } = await import("@/app/(app)/admin/users/[id]/page");
const { default: FlagPage } = await import("@/app/(app)/admin/flags/[id]/page");
const { default: TodoPage } = await import("@/app/(app)/coordinate/page");
const { default: FlagsPage } = await import("@/app/(app)/admin/flags/page");

describe("an assistant coordinator's own record on the staff screens", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let seq = 0;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    f = await setupFixture(db, "aos");
    session.run = (fn) => db.transaction(fn);
  });

  const as = (a: Actor) => {
    session.actor = a;
  };
  async function assistant(): Promise<Actor> {
    return (await makeUser(get().db, "assistant_coordinator", `aos-asst${seq++}@example.test`, { rankId: f.rank["Deputy Sheriff"] })).actor;
  }
  async function invoiceFor(payee: Actor, status: "pending_review" | "approved_unsent") {
    const { job, positionId } = await f.mkJob();
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: payee.userId, status: "billed" }).returning();
    const inv = await f.run((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 360, rateCents: 7000, status: "pending_review" }));
    if (status !== "pending_review") await get().db.update(invoices).set({ status }).where(eq(invoices.id, inv.id));
    const { invoiceNumberPrefix } = await f.run((tx) => getSettings(tx));
    return { ...inv, ref: formatInvoiceNumber(invoiceNumberPrefix, inv.number) };
  }
  async function flag(name: string, holders: Actor[]) {
    const [q] = await get().db.insert(qualifications).values({ name }).returning();
    for (const h of holders) await get().db.insert(userQualifications).values({ userId: h.userId, qualificationId: q.id });
    return q.id;
  }
  async function pendingW9(a: Actor) {
    const { db } = get();
    const [file] = await db
      .insert(files)
      .values({ storageKey: `w9/${uuidv7()}`, filename: "W-9.pdf", contentType: "application/pdf", size: 10, encrypted: true, ownerUserId: a.userId, kind: "w9" })
      .returning();
    await db.update(w9s).set({ current: false }).where(and(eq(w9s.userId, a.userId), eq(w9s.current, true)));
    await db.insert(w9s).values({ userId: a.userId, fileId: file.id, current: true, status: "pending", uploadedAt: new Date() });
  }
  const nameOf = async (a: Actor) => (await get().db.select({ name: users.name }).from(users).where(eq(users.id, a.userId)))[0].name;
  const userPage = async (id: string) => renderToStaticMarkup(await UserPage({ params: Promise.resolve({ id }) }));
  const flagPage = async (id: string) => renderToStaticMarkup(await FlagPage({ params: Promise.resolve({ id }) }));
  const invoicePage = async (ref: string) => renderToStaticMarkup(await InvoicePage({ params: Promise.resolve({ id: ref }) }));

  test("their own invoice shows no staff actions and says who reviews it; a coordinator's own keeps them", async () => {
    const asst = await assistant();
    const own = await invoiceFor(asst, "pending_review");
    as(asst);
    const html = await invoicePage(own.ref);
    expect(html).not.toContain("Approve and send");
    expect(html).not.toContain(">Send back<");
    expect(html).toContain("Another coordinator or assistant coordinator reviews your invoice.");

    const coordOwn = await invoiceFor(f.coord, "pending_review");
    as(f.coord);
    const coordHtml = await invoicePage(coordOwn.ref);
    expect(coordHtml).toContain("Approve and send");
    expect(coordHtml).not.toContain("reviews your invoice");
  });

  test("Payments offers Send now on others' approved invoices, not on their own", async () => {
    const asst = await assistant();
    const own = await invoiceFor(asst, "approved_unsent");
    const theirs = await invoiceFor(await f.person(), "approved_unsent");
    as(asst);
    const html = renderToStaticMarkup(await PaymentsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain(`aria-label="Send now, ${theirs.ref}"`);
    expect(html).not.toContain(`aria-label="Send now, ${own.ref}"`);
    expect(html).toContain("Another coordinator or assistant coordinator sends your invoice.");
  });

  test("their own user page has no flag, rank or W-9 review controls and says who does it", async () => {
    const asst = await assistant();
    await flag("Own page held", [asst]);
    await flag("Own page not held", []);
    await pendingW9(asst);
    as(asst);
    const html = await userPage(asst.userId);
    expect(html).not.toContain('aria-label="Revoke ');
    expect(html).not.toContain("Grant flag");
    expect(html).toContain("Another coordinator or assistant coordinator changes your flags.");
    expect(html).not.toContain(">Approve<");
    expect(html).toContain("Another coordinator or assistant coordinator reviews your W-9.");
    // Another assistant's page keeps every control.
    const other = await assistant();
    await flag("Other page held", [other]);
    await pendingW9(other);
    const otherHtml = await userPage(other.userId);
    expect(otherHtml).toContain('aria-label="Revoke Other page held"');
    expect(otherHtml).toContain("Grant flag");
    expect(otherHtml).toContain(">Approve<");
  });

  test("Edit account on their own page offers no rank picker; on another assistant's page it does", async () => {
    const asst = await assistant();
    const other = await assistant();
    as(asst);
    expect(await userPage(asst.userId)).toContain('data-edit-account-ranks="none"');
    expect(await userPage(other.userId)).toContain('data-edit-account-ranks="picker"');
  });

  test("a coordinator's own user page keeps the flag controls", async () => {
    await flag("Coordinator held", [f.coord]);
    as(f.coord);
    const html = await userPage(f.coord.userId);
    expect(html).toContain('aria-label="Revoke Coordinator held"');
    expect(html).toContain("Grant flag");
    expect(html).not.toContain("changes your flags");
  });

  test("a flag's page leaves the assistant out of Grant and says who changes their own", async () => {
    const asst = await assistant();
    const held = await flag("Flag page held", [asst]);
    const open = await flag("Flag page open", []);
    expect((await f.run((tx) => flagRecord(asst, tx, held))).holders.find((h) => h.userId === asst.userId)?.canChange).toBe(false);
    const candidates = (await f.run((tx) => flagRecord(asst, tx, open))).candidates.map((c) => c.id);
    expect(candidates).not.toContain(asst.userId);
    expect(candidates.length).toBeGreaterThan(0);
    expect((await f.run((tx) => flagRecord(f.coord, tx, open))).candidates.map((c) => c.id)).toContain(f.coord.userId);
    as(asst);
    const html = await flagPage(held);
    expect(html).not.toContain(`aria-label="Revoke Flag page held from `);
    expect(html).toContain("Another coordinator or assistant coordinator changes your flags.");
    expect(html).not.toContain("Admin account");
  });

  test("To-do offers Approve on others' addresses, not on their own", async () => {
    const asst = await assistant();
    const other = await assistant();
    const kept = { phone: null, mailingCheck: "kept" as const };
    await f.run((tx) => updateOwnContact(asst, tx, { ...kept, mailingAddress: "12 Elm St, Springfield, IL 62701" }));
    await f.run((tx) => updateOwnContact(other, tx, { ...kept, mailingAddress: "14 Elm St, Springfield, IL 62701" }));
    as(asst);
    const html = renderToStaticMarkup(await TodoPage());
    expect(html).toContain("Addresses to review");
    expect(html).toContain(`aria-label="Approve address, ${(await nameOf(other))}"`);
    expect(html).not.toContain(`aria-label="Approve address, ${(await nameOf(asst))}"`);
    expect(html).toContain("Another coordinator or assistant coordinator decides your request.");
  });

  test("the flag pages say a coordinator or admin decides for a coordinator's flag, to an assistant", async () => {
    const asst = await assistant();
    const held = await flag("Coordinator holds it", [f.coord]);
    await get().db.insert(qualificationRequests).values({ userId: f.coord.userId, qualificationId: await flag("Coordinator asked", []) });
    as(asst);
    const page = await flagPage(held);
    expect(page).toContain("Coordinator or admin account");
    expect(page).not.toContain(">Admin account<");
    const list = renderToStaticMarkup(await FlagsPage());
    expect(list).toContain("A coordinator or admin decides this one");
    expect(list).not.toContain("An admin decides this one");
  });
});
