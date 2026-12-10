import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";

const ROOT = process.cwd();
const SKIP = ["src/domain/auth/policy.ts", "src/domain/auth/roles.ts"];

/** Hand-written coordinator and admin pairs that a later task owns. Each task deletes its entries. */
const ALLOWED: string[] = [
  "src/domain/audit/audit.ts", // Task 11 (isAgencyStaff)
  "src/domain/audit/search.ts", // Task 11 (isAgencyStaff)
  "src/domain/auth/invites.ts", // Task 10
  "src/domain/email-messages/store.ts", // Task 11 (isAgencyStaff)
  "src/domain/jobs/confidential.ts", // Task 9
  "src/domain/notifications/catalog.ts", // Task 15
  "src/domain/notifications/notify.ts", // Task 9
  "src/domain/notifications/personal.ts", // Task 18
  "src/domain/settings/settings.ts", // Task 11 (isAgencyStaff)
];

/** SQL role lists that name coordinator without assistant_coordinator. */
const ALLOWED_LISTS: string[] = [
  "src/domain/notifications/audiences.ts", // Task 17
  "src/domain/users/access-review.ts", // reviewers only, for good
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const files = sourceFiles(join(ROOT, "src")).map((p) => ({ path: relative(ROOT, p).split(sep).join("/"), text: readFileSync(p, "utf8") }));

// A role-like identifier (role, actorRole, user.role) compared with "admin" or "coordinator", operands in either
// order, the other value following within a short span. An array or Set literal holding exactly the pair counts too.
const ID = String.raw`[\w.?]*[rR]ole`;
const Q = String.raw`["'\x60]`;
const COMPARE = new RegExp(String.raw`${ID}\s*[!=]==\s*${Q}(admin|coordinator)${Q}|${Q}(admin|coordinator)${Q}\s*[!=]==\s*${ID}\b`, "g");
function hasPair(text: string): boolean {
  const hits = [...text.matchAll(COMPARE)].map((m) => ({ at: m.index ?? 0, value: m[1] ?? m[2] }));
  if (hits.some((a) => hits.some((b) => b.value !== a.value && Math.abs(b.at - a.at) < 160))) return true;
  // inArray lists are checked by the SQL list test.
  return [...text.replace(/inArray\([^)]*\)/g, "").matchAll(/\[([^[\]]*)\]/g)].some((m) => {
    const items = [...m[1].matchAll(/["'`]([^"'`]*)["'`]/g)].map((i) => i[1]).sort();
    return items.join() === "admin,coordinator" && m[1].split(",").filter((x) => x.trim()).length === 2;
  });
}

// inArray(<something>role, [ ... ]) lists.
const LIST = /inArray\(\s*[\w.]*role\s*,\s*\[([^\]]*)\]/g;
function listsWithoutAssistant(text: string): boolean {
  return [...text.matchAll(LIST)].some((m) => m[1].includes('"coordinator"') && !m[1].includes('"assistant_coordinator"'));
}

describe("role checks", () => {
  test("outside policy.ts and roles.ts, no source compares a role with the coordinator and admin pair by hand", () => {
    const found = files.filter((f) => !SKIP.includes(f.path) && hasPair(f.text)).map((f) => f.path).sort();
    expect(found).toEqual([...ALLOWED].sort());
  });

  test("every SQL role list that names coordinator also decides on assistant_coordinator", () => {
    const found = files.filter((f) => listsWithoutAssistant(f.text)).map((f) => f.path).sort();
    expect(found).toEqual([...ALLOWED_LISTS].sort());
  });
});

describe("scan cases", () => {
  test.each([
    'actor.role === "admin" || actor.role === "coordinator"',
    'if (actorRole !== "coordinator" && actorRole !== "admin") x()',
    '"coordinator" === role || "admin" === role',
    "role === 'admin' || role === 'coordinator'",
    '["coordinator", "admin"].includes(role)',
    "new Set<Role>(['admin', 'coordinator'])",
    "const ROLES = [`admin`, `coordinator`];",
  ])("catches %s", (code) => expect(hasPair(code)).toBe(true));

  test.each([
    'role === "admin"',
    'actor.role !== "admin"',
    '["admin", "coordinator", "assistant_coordinator"].includes(role)',
    'roles = ["personnel", "coordinator", "admin"]',
    'role === "coordinator" || role === "personnel"',
  ])("ignores %s", (code) => expect(hasPair(code)).toBe(false));
});
