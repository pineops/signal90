import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, jobs, users, vendors } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { sendBackInvoice } from "@/domain/invoices/review";
import { updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { agencyDateParts, agencyInstant } from "@/domain/time/agency-time";
import { clock } from "@/app/(app)/_personnel/format";

/**
 * The Bill page offers "Didn't work this detail?" only on the person's own signed-up sign-up: around the bill form once
 * the detail has ended, alone (with when billing opens) while it runs, and never when staff bill for someone, for a
 * late cancellation or on a re-bill. The page is rendered against the database.
 */
const session = vi.hoisted(() => ({ actor: null as unknown as Actor, run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown> }));
vi.mock("@/app/(app)/_personnel/session", () => ({ personnelActor: () => Promise.resolve(session.actor) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn(), reportNotWorkedAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), redirect: vi.fn() }));

const { default: BillPage } = await import("@/app/(app)/billing/bill/[id]/page");
const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");
const { NotWorked } = await import("@/app/(app)/billing/bill/[id]/NotWorked");

const DAY = 24 * HOUR;

/** The first element of `type` in the page's tree. */
function find<P>(node: ReactNode, type: unknown): ReactElement<P> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = find<P>(n, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node as ReactElement<P>;
  return find<P>((node.props as { children?: ReactNode }).children, type);
}

describe("bill page: Didn't work this detail?", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "notworked");
    const admin = (await makeUser(db, "admin", "notworked-admin@example.test")).actor;
    await db.transaction((t) =>
      updateSettings(admin, t, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
      }),
    );
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    deputy = await fx.person();
    await db.update(users).set({ name: "Rowan Notworked", mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, deputy.userId));
    session.actor = deputy;
    session.run = (fn) => get().db.transaction(fn);
  });

  afterEach(() => {
    session.actor = deputy;
  });

  /** A detail of the deputy's from `start` to `end`, with their sign-up in `status`. */
  async function detail(start: Date, end: Date, status: "signed_up" | "late_canceled" = "signed_up") {
    const { job, positionId } = await fx.mkJob();
    await get().db.update(jobs).set({ startAt: start, endAt: end, releaseAt: new Date(start.getTime() - 30 * DAY) }).where(eq(jobs.id, job.id));
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: deputy.userId, status }).returning();
    return { a, start, end };
  }

  /** A detail that ran `daysAgo` days ago, from 5 to 11 PM UTC. */
  function ended(daysAgo: number, status: "signed_up" | "late_canceled" = "signed_up") {
    const day = new Date(Date.now() - daysAgo * DAY);
    day.setUTCHours(0, 0, 0, 0);
    return detail(new Date(day.getTime() + 17 * HOUR), new Date(day.getTime() + 23 * HOUR), status);
  }

  const page = (assignmentId: string) => BillPage({ params: Promise.resolve({ id: assignmentId }), searchParams: Promise.resolve({}) });

  test("the person's own ended detail: the bill form inside NotWorked", async () => {
    const { a } = await ended(5);
    const tree = await page(a.id);
    const card = find<Parameters<typeof NotWorked>[0]>(tree, NotWorked);
    expect(card?.props.assignmentId).toBe(a.id);
    expect(isValidElement(card?.props.children) && (card.props.children as ReactElement).type).toBe(BillForm);
  });

  test("staff billing for someone: no NotWorked", async () => {
    const { a } = await ended(6);
    session.actor = fx.coord;
    const tree = await page(a.id);
    expect(find(tree, BillForm)).not.toBeNull();
    expect(find(tree, NotWorked)).toBeNull();
  });

  test("a late cancellation: no NotWorked", async () => {
    const { a } = await ended(7, "late_canceled");
    const tree = await page(a.id);
    expect(find<Parameters<typeof BillForm>[0]>(tree, BillForm)?.props.lateCancel).toBe(true);
    expect(find(tree, NotWorked)).toBeNull();
  });

  test("a re-bill after a send-back: no NotWorked", async () => {
    const { a, start, end } = await ended(8);
    const { invoice } = await get().db.transaction((t) => billAssignment(deputy, t, a.id, { startAt: start, endAt: end, attachW9: false }));
    await get().db.transaction((t) => sendBackInvoice(fx.coord, t, invoice.id, "Check the hours"));
    const tree = await page(a.id);
    expect(find<Parameters<typeof BillForm>[0]>(tree, BillForm)?.props.rebill).toBe(true);
    expect(find(tree, NotWorked)).toBeNull();
  });

  test("started, not ended: NotWorked with the after-the-end line and no bill form", async () => {
    const { a } = await detail(new Date(Date.now() - HOUR), new Date(Date.now() + 2 * HOUR));
    const tree = await page(a.id);
    expect(find<Parameters<typeof NotWorked>[0]>(tree, NotWorked)?.props.assignmentId).toBe(a.id);
    expect(find(tree, BillForm)).toBeNull();
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("You can bill this detail after it ends at");
    expect(html).toContain("I didn&#x27;t work it");
    expect(html).not.toContain("Nothing to bill here");
  });

  test("started, ending on the next agency day: the end time names the day", async () => {
    const now = new Date();
    const p = agencyDateParts(now);
    const end = agencyInstant(p.year, p.month, p.day + 1, 2, 0);
    const { a } = await detail(new Date(now.getTime() - HOUR), end);
    const html = renderToStaticMarkup(await page(a.id));
    expect(html).toContain(`You can bill this detail after it ends at <time dateTime="${end.toISOString()}">${clock(end)} tomorrow</time>.`);
  });

  test("staff on someone else's started, not ended detail: Nothing to bill here", async () => {
    const { a } = await detail(new Date(Date.now() - HOUR), new Date(Date.now() + 2 * HOUR));
    session.actor = fx.coord;
    const tree = await page(a.id);
    expect(find(tree, NotWorked)).toBeNull();
    expect(renderToStaticMarkup(tree)).toContain("Nothing to bill here");
  });

  test("not started yet: Nothing to bill here", async () => {
    const { a } = await detail(new Date(Date.now() + 2 * HOUR), new Date(Date.now() + 6 * HOUR));
    const tree = await page(a.id);
    expect(find(tree, NotWorked)).toBeNull();
    expect(renderToStaticMarkup(tree)).toContain("Nothing to bill here");
  });
});
