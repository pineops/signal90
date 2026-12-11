import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import type { Action } from "@/domain/auth/policy";
import { overrideBillingLock } from "@/domain/billing/lock";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * The To-do page lists lifted sign-up locks only for someone who may change them. A role that opens To-do without
 * `billing.overrideLock` gets the page without that list, not a page error.
 */
const session = vi.hoisted(() => ({
  actor: null as unknown as Actor,
  run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
  denied: new Set<string>(),
}));
vi.mock("@/app/(app)/coordinate/_coordinator/session", () => ({ coordinatorActor: () => Promise.resolve(session.actor) }));
vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve(null) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }), redirect: vi.fn() }));
vi.mock("@/domain/auth/policy", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/domain/auth/policy")>();
  const { ForbiddenError } = await import("@/domain/errors");
  const can = (actor: Actor, action: Action, ctx?: Parameters<typeof real.can>[2]) => !session.denied.has(action) && real.can(actor, action, ctx);
  return {
    ...real,
    can,
    assertCan: (actor: Actor, action: Action, ctx?: Parameters<typeof real.can>[2]) => {
      if (!can(actor, action, ctx)) throw new ForbiddenError();
    },
  };
});

const { default: TodoPage } = await import("@/app/(app)/coordinate/page");

describe("To-do page: lifted sign-up locks", () => {
  const get = useTestDb();
  useEmailQueue(get);

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    const coord = (await makeUser(db, "coordinator", "todo-lifted-coord@example.test")).actor;
    const deputy = (await makeUser(db, "personnel", "todo-lifted-deputy@example.test")).actor;
    await db.transaction((t) => overrideBillingLock(coord, t, deputy.userId, { reason: "Waiting on paperwork", until: new Date(Date.now() + 86_400_000) }));
    session.actor = coord;
    session.run = (fn) => db.transaction(fn);
  });

  const html = async () => renderToStaticMarkup(await TodoPage());

  test("someone who may change lifts sees the list", async () => {
    session.denied.clear();
    expect(await html()).toContain("Lifted sign-up locks");
  });

  test("someone without billing.overrideLock gets the page without the list", async () => {
    session.denied.add("billing.overrideLock");
    const page = await html();
    expect(page).not.toContain("Lifted sign-up locks");
    expect(page).toContain("Good");
  });
});
