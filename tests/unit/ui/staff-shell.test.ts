import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

vi.mock("@/ui/shell/load-shell", () => ({ loadShell: vi.fn() }));
vi.mock("@/ui/shell/request", () => ({ withTx: vi.fn() }));

import { PERSONNEL_PAGE, STAFF_PAGE } from "@/ui/shell/record-title";

/** A coordinator-and-admin role pair written out by hand, either order, as an "or" of equals or an "and" of not-equals. */
const PAIRS = [
  /role\s*===\s*"coordinator"\s*\|\|[^\n]*role\s*===\s*"admin"/,
  /role\s*===\s*"admin"\s*\|\|[^\n]*role\s*===\s*"coordinator"/,
  /role\s*!==\s*"coordinator"\s*&&[^\n]*role\s*!==\s*"admin"/,
  /role\s*!==\s*"admin"\s*&&[^\n]*role\s*!==\s*"coordinator"/,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(n) ? [p] : [];
  });
}

test("staff page titles name the record for an assistant", () => {
  expect(STAFF_PAGE).toContain("assistant_coordinator");
  expect(PERSONNEL_PAGE).toContain("assistant_coordinator");
});

test("no page or shell file compares a role with coordinator or admin by hand", () => {
  const offenders = [...files("src/app"), ...files("src/ui")].filter((f) => {
    const text = readFileSync(f, "utf8");
    return PAIRS.some((re) => re.test(text));
  });
  expect(offenders).toEqual([]);
});

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
  forbidden: () => {
    throw new Error("forbidden");
  },
}));

test("managementActor and coordinatorActor admit an assistant coordinator while agencySettingsActor refuses one", async () => {
  const { loadShell } = await import("@/ui/shell/load-shell");
  const { coordinatorActor } = await import("../../../src/app/(app)/coordinate/_coordinator/session");
  const { agencySettingsActor, managementActor } = await import("../../../src/app/(app)/admin/_admin/session");
  const asRole = (role: string) => vi.mocked(loadShell).mockResolvedValue({ actor: { role } } as never);
  asRole("assistant_coordinator");
  await expect(coordinatorActor()).resolves.toMatchObject({ role: "assistant_coordinator" });
  await expect(managementActor()).resolves.toMatchObject({ role: "assistant_coordinator" });
  await expect(agencySettingsActor()).rejects.toThrow("forbidden");
  asRole("personnel");
  await expect(managementActor()).rejects.toThrow("redirect:/");
  for (const r of ["coordinator", "admin"]) {
    asRole(r);
    await expect(managementActor()).resolves.toMatchObject({ role: r });
    await expect(agencySettingsActor()).resolves.toMatchObject({ role: r });
  }
});
