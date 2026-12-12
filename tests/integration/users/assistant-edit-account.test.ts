import { beforeAll, describe, expect, test, vi } from "vitest";
import type { ReactNode } from "react";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";

/**
 * Owner decision 10: Edit account on an assistant coordinator's own user page has no rank picker; on another
 * assistant's page it does. The page is loaded for real and its Edit account control opened with the props the page
 * gave it, drawn without a DOM (mini-render).
 */
vi.mock("react", async () => (await import("../../unit/ui/mini-render")).reactMock());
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
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => fn(), busy: false, error: null }) }));

const { mount } = await import("../../unit/ui/mini-render");
const { default: UserPage } = await import("@/app/(app)/admin/users/[id]/page");

type El = { type: unknown; props: Record<string, unknown> & { children?: ReactNode } };
const isEl = (n: unknown): n is El => typeof n === "object" && n !== null && "props" in n && "type" in n;
const nameOf = (e: El) => (typeof e.type === "function" ? e.type.name : "");

/** The first element named `name` under `n`. */
function find(n: unknown, name: string): El | undefined {
  if (Array.isArray(n)) {
    for (const c of n) {
      const hit = find(c, name);
      if (hit) return hit;
    }
    return undefined;
  }
  if (!isEl(n)) return undefined;
  return nameOf(n) === name ? n : find(n.props.children, name);
}

describe("Edit account on an assistant coordinator's user page", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let seq = 0;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "aea");
    session.run = (fn) => db.transaction(fn);
  });

  const assistant = async () => (await makeUser(get().db, "assistant_coordinator", `aea-asst${seq++}@example.test`, { rankId: f.rank["Deputy Sheriff"] })).actor;

  /** Opens Edit account as the page draws it for `id`, and returns the open form's text. */
  async function openEditAccount(id: string): Promise<string> {
    const page = await UserPage({ params: Promise.resolve({ id }) });
    const card = find(page, "AccountCard");
    if (!card) throw new Error("No account card on the page.");
    const edit = find((card.type as (p: unknown) => ReactNode)(card.props), "EditAccount");
    if (!edit) throw new Error("No Edit account on the page.");
    const s = mount(edit.type as (p: unknown) => ReactNode, edit.props, ["AccountFields"]);
    s.click("Edit account");
    return s.text();
  }

  test("their own page offers no rank picker and says who sets it; another assistant's page offers every rank", async () => {
    const asst = await assistant();
    const other = await assistant();
    session.actor = asst;
    const rankNames = Object.keys(f.rank);
    expect(rankNames.length).toBeGreaterThan(0);

    const own = await openEditAccount(asst.userId);
    expect(own).toContain("Save account");
    expect(own).toContain("A coordinator or another assistant coordinator sets your rank.");
    for (const r of rankNames) expect(own).not.toContain(r);

    const others = await openEditAccount(other.userId);
    expect(others).toContain("Save account");
    expect(others).not.toContain("sets your rank");
    for (const r of rankNames) expect(others).toContain(r);
  });
});
