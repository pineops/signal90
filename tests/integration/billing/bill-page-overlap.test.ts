import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, jobs, users, vendors } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Regression (fixed in 0.18.0): on the bill page, times that overlap another detail the person billed say "Submit for
 * review", not "Send invoice", because the server holds such a bill for review. The page is rendered against the
 * database, so the test covers the page's query of the person's billed details as well as the form.
 */
const session = vi.hoisted(() => ({ actor: null as unknown as Actor, run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown> }));
vi.mock("@/app/(app)/_personnel/session", () => ({ personnelActor: () => Promise.resolve(session.actor) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), redirect: vi.fn() }));

const { default: BillPage } = await import("@/app/(app)/billing/bill/[id]/page");
const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");

const DAY = 24 * HOUR;

/** The BillForm element in the page's tree. */
function findForm(node: ReactNode): ReactElement<Parameters<typeof BillForm>[0]> | null {
  if (Array.isArray(node)) {
    for (const n of node) {
      const found = findForm(n);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === BillForm) return node as ReactElement<Parameters<typeof BillForm>[0]>;
  return findForm((node.props as { children?: ReactNode }).children);
}

const text = (html: string) =>
  html
    .split("<")
    .map((part) => part.slice(part.indexOf(">") + 1))
    .join(" ");

describe("bill page: overlapping times go to review", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "overlap");
    const admin = (await makeUser(db, "admin", "overlap-admin@example.test")).actor;
    await db.transaction((t) =>
      updateSettings(admin, t, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
      }),
    );
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    deputy = await fx.person();
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, deputy.userId));
    session.actor = deputy;
    session.run = (fn) => get().db.transaction(fn);
  });

  /** A detail the deputy worked on `day`, from `startHour` to `endHour` hours after its midnight (UTC). */
  async function worked(day: Date, startHour: number, endHour: number) {
    const { job, positionId } = await fx.mkJob();
    const startAt = new Date(day.getTime() + startHour * HOUR);
    const endAt = new Date(day.getTime() + endHour * HOUR);
    await get().db.update(jobs).set({ startAt, endAt, releaseAt: new Date(startAt.getTime() - 30 * DAY) }).where(eq(jobs.id, job.id));
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: deputy.userId, status: "signed_up" }).returning();
    return { a, startAt, endAt };
  }

  async function form(assignmentId: string) {
    const tree = await BillPage({ params: Promise.resolve({ id: assignmentId }), searchParams: Promise.resolve({}) });
    const el = findForm(tree);
    if (!el) throw new Error("The bill page has no form.");
    return { props: el.props, text: text(renderToStaticMarkup(createElement(BillForm, el.props))) };
  }

  test("the button says Submit for review, and the server holds the bill for review", async () => {
    const day = new Date(Date.now() - 10 * DAY);
    day.setUTCHours(0, 0, 0, 0);
    const first = await worked(day, 17, 23);
    await get().db.transaction((t) => billAssignment(deputy, t, first.a.id, { startAt: first.startAt, endAt: first.endAt, attachW9: false }));
    // A second detail that evening whose scheduled times overlap the first one's billed times.
    const second = await worked(day, 21, 26);

    const page = await form(second.a.id);
    expect(page.props.overlaps).toEqual([{ start: first.startAt.getTime(), end: first.endAt.getTime() }]);
    expect(page.text).toContain("Submit for review");
    expect(page.text).not.toContain("Send invoice");
    expect(page.text).toContain("Times that overlap another detail you billed go to a coordinator for review before the invoice is sent.");

    const r = await get().db.transaction((t) => billAssignment(deputy, t, second.a.id, { startAt: second.startAt, endAt: second.endAt, attachW9: false }));
    expect(r.delivery).toBe("held_for_review");
    expect(r.invoice.status).toBe("pending_review");
  });

  test("a detail at other times says Send invoice", async () => {
    const day = new Date(Date.now() - 20 * DAY);
    day.setUTCHours(0, 0, 0, 0);
    const other = await worked(day, 17, 23);
    const page = await form(other.a.id);
    expect(page.text).toContain("Send invoice");
    expect(page.text).not.toContain("Submit for review");
  });
});
