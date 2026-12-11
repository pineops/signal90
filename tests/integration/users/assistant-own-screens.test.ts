import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { assignments, invoices } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { createInvoice } from "@/domain/invoices/invoices";
import { formatInvoiceNumber } from "@/domain/links";
import { getSettings } from "@/domain/settings/settings";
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

const { default: InvoicePage } = await import("@/app/(app)/invoices/[id]/page");
const { default: PaymentsPage } = await import("@/app/(app)/coordinate/payments/page");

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
});
