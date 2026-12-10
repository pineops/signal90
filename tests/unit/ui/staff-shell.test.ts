import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";

vi.mock("@/ui/shell/load-shell", () => ({ loadShell: vi.fn() }));
vi.mock("@/ui/shell/request", () => ({ withTx: vi.fn() }));

import { PERSONNEL_PAGE, STAFF_PAGE } from "@/ui/shell/record-title";

const PAIR =
  /role\s*===\s*"coordinator"\s*\|\|[^\n]*role\s*===\s*"admin"|role\s*===\s*"admin"\s*\|\|[^\n]*role\s*===\s*"coordinator"|role\s*!==\s*"coordinator"\s*&&[^\n]*role\s*!==\s*"admin"|role\s*!==\s*"admin"\s*&&[^\n]*role\s*!==\s*"coordinator"/;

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
  const offenders = [...files("src/app"), ...files("src/ui")].filter((f) => PAIR.test(readFileSync(f, "utf8")));
  expect(offenders).toEqual([]);
});
