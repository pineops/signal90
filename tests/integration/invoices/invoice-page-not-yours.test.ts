import { beforeAll, describe, expect, test, vi } from "vitest";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { assignments } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { createInvoice } from "@/domain/invoices/invoices";

/**
 * An old invoice address by id moves to the invoice's number only for someone who may see it. Anyone else gets the
 * same not-found page as for no such invoice, not a move that tells the number (audit 2026-12-21, AUD-ACC-01).
 */
const session = vi.hoisted(() => ({
  actor: null as unknown as Actor,
  run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
}));
vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve({ actor: session.actor, profile: { name: "Pat Example" } }) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
}));

const { default: InvoicePage } = await import("@/app/(app)/invoices/[id]/page");

describe("the invoice page by id", () => {
  const get = useTestDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let owner: Actor;
  let invoiceId: string;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "invnoty");
    session.run = (fn) => db.transaction(fn);
    owner = await f.person();
    const { job, positionId } = await f.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: owner.userId, status: "billed" }).returning();
    invoiceId = (await f.run((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 360, rateCents: 7000, status: "pending_review" }))).id;
  });

  const open = (id: string) => InvoicePage({ params: Promise.resolve({ id }) });

  test("moves to the number for the payee and for staff", async () => {
    session.actor = owner;
    await expect(open(invoiceId)).rejects.toThrow(/^redirect \/invoices\//);
    session.actor = f.coord;
    await expect(open(invoiceId)).rejects.toThrow(/^redirect \/invoices\//);
  });

  test("another deputy gets the missing page, as for an id that does not exist", async () => {
    session.actor = await f.person();
    await expect(open(invoiceId)).rejects.toThrow("not found");
    await expect(open(uuidv7())).rejects.toThrow("not found");
  });
});
