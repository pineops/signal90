import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { byText } from "@/lib/sort";

/**
 * Owner decision 3: assistant coordinators never reach an agency-wide page or setting. Every such page calls
 * agencySettingsActor (or systemActor), and every such server action runs through agencyAct, so the refusal happens on
 * the server whatever the screen shows.
 */

vi.mock("@/ui/shell/load-shell", () => ({ loadShell: vi.fn() }));
vi.mock("@/ui/shell/request", () => ({
  requestContext: vi.fn(),
  runInRequest: (_ctx: unknown, fn: () => unknown) => fn(),
  withTx: (fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

const ADMIN = "src/app/(app)/admin";
const read = (path: string) => readFileSync(path, "utf8");

/** The source of one exported function: from its declaration to the next top-level export. */
function bodyOf(file: string, name: string): string {
  const text = read(file);
  const start = text.indexOf(`export async function ${name}(`);
  if (start < 0) throw new Error(`${name} not found in ${file}`);
  const next = text.indexOf("\nexport ", start + 1);
  return text.slice(start, next < 0 ? text.length : next);
}

const exportedActions = (file: string) => [...read(file).matchAll(/^export async function (\w+)\(/gm)].map((m) => m[1]);

const DECISION_3_IN_ACTIONS = [
  "createFlagAction",
  "renameFlagAction",
  "flagActiveAction",
  "previewRankChangeAction",
  "applyRankChangeAction",
  "renameRankAction",
  "rankActiveAction",
  "deleteRankAction",
  "saveSeasonAction",
  "deleteSeasonAction",
  "saveSettingsAction",
  "setW9ModeAction",
  "saveW9EmailAction",
  "deleteStoredW9FilesAction",
  "setAgencyChannelAction",
  "listCreateAction",
  "listRenameAction",
  "listActiveAction",
  "savePositionTypeAction",
  "deletePositionTypeAction",
  "positionActiveAction",
  "removeLogoAction",
  "startReviewAction",
  "planKeepAction",
  "keepItemsAction",
  "reviewChangeAction",
  "decideReviewItemAction",
  // A sign-in email is changed by coordinators and admins only (owner decision 2026-12-14).
  "changeEmailAction",
];

/** The Management actions assistant coordinators use for their own work (owner decision 2). */
const ASSISTANT_IN_ACTIONS = [
  "inviteUserAction",
  "updateUserAction",
  "setHireDateAction",
  "suspendUserAction",
  "reviewW9Action",
  "createW9RequestAction",
  "liftSuspensionAction",
  "departureChecklistAction",
  "deactivateUserAction",
  "reactivateUserAction",
  "writeOffDetailAction",
  "resendInviteAction",
  "grantFlagAction",
  "setManagedVendorsAction",
  "revokeFlagAction",
  "decideFlagRequestAction",
  "recordW9ReceivedAction",
  "recordW9sReceivedAction",
  "removeReceivedW9Action",
  "createPresetAction",
  "updatePresetAction",
  "presetActiveAction",
];

const WHOLLY_AGENCY = [`${ADMIN}/_admin/message-actions.ts`, `${ADMIN}/files/actions.ts`, `${ADMIN}/shifts/actions.ts`];

const DECISION_3_ACTIONS: Array<[string, string[]]> = [[`${ADMIN}/_admin/actions.ts`, DECISION_3_IN_ACTIONS], ...WHOLLY_AGENCY.map((f): [string, string[]] => [f, exportedActions(f)])];

const DECISION_3_PAGES = [
  "access-review/page.tsx",
  "access-review/[id]/page.tsx",
  "agency/page.tsx",
  "audit/page.tsx",
  "audit/entries/[id]/page.tsx",
  "files/page.tsx",
  "files/[id]/page.tsx",
  "lists/[list]/page.tsx",
  "positions/page.tsx",
  "ranks/page.tsx",
  "seasons/page.tsx",
  "settings/[group]/page.tsx",
  "settings/[group]/email/[key]/page.tsx",
  "settings/notifications/page.tsx",
  "shifts/page.tsx",
  "system/layout.tsx",
].map((p) => `${ADMIN}/${p}`);

/** The Management pages assistant coordinators open (the layout lets them in; each page then uses managementActor). */
const ASSISTANT_PAGES = ["layout.tsx", "page.tsx", "users/page.tsx", "users/[id]/page.tsx", "flags/page.tsx", "flags/[id]/page.tsx", "w9/page.tsx", "note-presets/page.tsx"].map((p) => `${ADMIN}/${p}`);

/** An agency-wide action, in the form the action wrappers take. */
const AGENCY_CALL = /\bagencyAct(OutsideTx)?\(/;

function pagesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return pagesUnder(p);
    return /^(page|layout|route)\.tsx?$/.test(n) ? [relative(process.cwd(), p).split(sep).join("/")] : [];
  });
}

describe("decision-3 sources", () => {
  test("every decision-3 server action is wrapped in agencyAct", () => {
    for (const [file, names] of DECISION_3_ACTIONS) {
      expect(names.length).toBeGreaterThan(0);
      for (const n of names) expect(bodyOf(file, n), `${file} ${n}`).toMatch(AGENCY_CALL);
    }
  });

  test("every Management action is either agency-wide or on the assistant list", () => {
    const file = `${ADMIN}/_admin/actions.ts`;
    expect(exportedActions(file).sort(byText)).toEqual([...DECISION_3_IN_ACTIONS, ...ASSISTANT_IN_ACTIONS].sort(byText));
    for (const n of ASSISTANT_IN_ACTIONS) expect(bodyOf(file, n), n).not.toMatch(AGENCY_CALL);
  });

  test("every decision-3 page calls agencySettingsActor", () => {
    for (const page of DECISION_3_PAGES) expect(read(page), page).toMatch(/agencySettingsActor\(\)/);
  });

  test("every page under Management is either an assistant page or refuses an assistant", () => {
    const pages = pagesUnder(ADMIN);
    for (const p of ASSISTANT_PAGES) expect(pages, p).toContain(p);
    for (const page of pages) {
      const text = read(page);
      if (ASSISTANT_PAGES.includes(page)) expect(text, page).toMatch(/managementActor\(\)/);
      else expect(text, page).toMatch(/\b(agencySettingsActor|systemActor)\(\)/);
    }
  });
});

describe("the Management session", () => {
  const asRole = async (role: string) => {
    const { loadShell } = await import("@/ui/shell/load-shell");
    vi.mocked(loadShell).mockResolvedValue({ actor: { role } } as never);
    const { requestContext } = await import("@/ui/shell/request");
    vi.mocked(requestContext).mockResolvedValue({ actor: { role, userId: "u1" } } as never);
  };
  beforeEach(() => vi.clearAllMocks());

  test("agencySettingsActor refuses an assistant coordinator and admits coordinators and admins", async () => {
    const { agencySettingsActor } = await import("../../../src/app/(app)/admin/_admin/session");
    await asRole("assistant_coordinator");
    await expect(agencySettingsActor()).rejects.toThrow("forbidden");
    await asRole("personnel");
    await expect(agencySettingsActor()).rejects.toThrow("redirect:/");
    for (const r of ["coordinator", "admin"]) {
      await asRole(r);
      await expect(agencySettingsActor()).resolves.toMatchObject({ role: r });
    }
  });

  test("agencyAct refuses an assistant coordinator before the action runs", async () => {
    const { agencyAct, agencyActOutsideTx } = await import("../../../src/app/(app)/admin/_admin/session");
    const fn = vi.fn(() => Promise.resolve({ ok: true as const }));
    await asRole("assistant_coordinator");
    await expect(agencyAct(fn)).resolves.toEqual({ ok: false, error: "Coordinators and admins only." });
    await expect(agencyActOutsideTx(fn)).resolves.toEqual({ ok: false, error: "Coordinators and admins only." });
    expect(fn).not.toHaveBeenCalled();
    await asRole("coordinator");
    await expect(agencyAct(fn)).resolves.toEqual({ ok: true });
    await expect(agencyActOutsideTx(fn)).resolves.toEqual({ ok: true });
    expect(fn).toHaveBeenCalledTimes(2);
  });
});

describe("the Audit log report (owner decision 3)", () => {
  test("only coordinators and admins may use the Audit log dataset, and the reports list filters by it", async () => {
    const { mayUseDataset } = await import("@/domain/reports/datasets");
    expect(mayUseDataset("assistant_coordinator", "audit")).toBe(false);
    expect(mayUseDataset("coordinator", "audit")).toBe(true);
    expect(mayUseDataset("admin", "audit")).toBe(true);
    expect(mayUseDataset("assistant_coordinator", "invoices")).toBe(true);
    expect(read("src/app/(app)/coordinate/reports/page.tsx")).toMatch(/mayUseDataset\(actor\.role/);
  });
});
