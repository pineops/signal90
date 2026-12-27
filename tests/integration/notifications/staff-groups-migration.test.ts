import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { foldersUpTo } from "../../setup/migrations";
import { STAFF_TYPES_0_18_0 } from "../../setup/staff-types-0-18-0";
import { createDb } from "@/db/client";
import { migrationsFolder } from "@/db/migrate";
import { getSettings } from "@/domain/settings/settings";
import { settings } from "@/db/schema";
import { CATALOG, STAFF_GROUPS, type CatalogKey } from "@/domain/notifications/catalog";
import { byText } from "@/lib/sort";

const SQL_FILE = join(process.cwd(), "src/db/migrations/0069_assistant_coordinator.sql");

/** The statement of migration 0069 that moves the stored staff switches. */
function moveStatement(): string {
  const statement = readFileSync(SQL_FILE, "utf8")
    .split("--> statement-breakpoint")
    .find((s) => s.includes("notificationChannels"));
  if (!statement) throw new Error("Migration 0069 has no statement for the stored notification switches.");
  return statement;
}

/** The staff groups the catalog lists for a type, in STAFF_GROUPS order. */
const staffGroupsOf = (type: CatalogKey) => STAFF_GROUPS.filter((g) => CATALOG[type].groups.includes(g));

/** Types added after migration 0069: no stored switch for them existed to move. */
const AFTER_0069: ReadonlySet<CatalogKey> = new Set<CatalogKey>(["auth.email_changed", "assignment.not_worked_reported", "server.email_secret_expiring"]);

type Channels = Record<string, Record<string, Record<string, boolean>>>;

describe("migration 0069: stored staff notification switches move to the staff groups", () => {
  const get = useTestDb();

  /** A database migrated to 0068 with `stored` as its settings, then upgraded: the stored switches and the read. */
  async function upgrade(name: string, stored: Record<string, unknown>) {
    const { db: main, url } = get();
    await main.execute(sql.raw(`create database ${name}`));
    const db = createDb(url.replace(/\/test$/, `/${name}`));
    try {
      await migrate(db, { migrationsFolder: await foldersUpTo("0069_assistant_coordinator") });
      await db.insert(settings).values({ value: stored });
      await migrate(db, { migrationsFolder });
      const [row] = await db.select().from(settings);
      const read = await db.transaction((tx) => getSettings(tx));
      return { raw: (row.value as { notificationChannels?: Channels }).notificationChannels, read: read.notificationChannels as Channels };
    } finally {
      await db.$client.end();
    }
  }

  test("every stored staff switch moves to the groups the catalog lists, and settings read back", async () => {
    const stored: Channels = {};
    for (const type of STAFF_TYPES_0_18_0) {
      const entry = CATALOG[type];
      // Locked types could only hold true; email-only types had no push for staff.
      let staff: Record<string, boolean> = { email: false, push: false };
      if (entry.locked) staff = { email: true };
      else if (entry.emailOnly) staff = { email: false };
      stored[type] = { staff };
    }
    const { raw, read } = await upgrade("staff_groups_migration", { notificationChannels: stored });
    for (const type of STAFF_TYPES_0_18_0) {
      expect(Object.keys(raw?.[type] ?? {}).sort(byText), type).toEqual([...staffGroupsOf(type)].sort(byText));
      for (const group of staffGroupsOf(type)) expect(raw?.[type][group], `${type} ${group}`).toEqual(stored[type].staff);
    }
    expect(read).toEqual(raw);
    expect(read["invoice.review_waiting"]).toEqual({ assistant: { email: false, push: false }, coordinator: { email: false, push: false }, admin: { email: false, push: false } });
    expect(read["access_review.reminder"]).toEqual({ coordinator: { email: false, push: false }, admin: { email: false, push: false } });
    expect(read["settings.email_replaced"]).toEqual({ admin: { email: true } });
  });

  test("a personnel switch on a shared type is left as it was", async () => {
    const { raw, read } = await upgrade("staff_groups_personnel", {
      notificationChannels: { "ops_plan.overdue": { personnel: { email: false }, staff: { push: false } }, "job.changed": { personnel: { push: false } } },
    });
    expect(raw).toEqual({
      "ops_plan.overdue": { personnel: { email: false }, assistant: { push: false }, coordinator: { push: false }, admin: { push: false } },
      "job.changed": { personnel: { push: false } },
    });
    expect(read).toEqual(raw);
  });

  test("an empty staff group stored next to a staff switch does not drop it", async () => {
    const { raw, read } = await upgrade("staff_groups_empty_group", { notificationChannels: { "invoice.review_waiting": { staff: { email: false }, assistant: {} } } });
    expect(raw).toEqual({ "invoice.review_waiting": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } } });
    expect(read).toEqual(raw);
  });

  test("an install with no stored switches is unchanged", async () => {
    const { raw, read } = await upgrade("staff_groups_empty", { notificationChannels: {} });
    expect(raw).toEqual({});
    expect(read).toEqual({});
  });

  test("the statement's type lists are the catalog's staff groups", () => {
    const fromSql: Record<string, string[]> = {};
    for (const [, keys, groups] of moveStatement().matchAll(/WHEN t\.k IN \(([^)]*)\) THEN ARRAY\[([^\]]*)\]/g)) {
      const group = groups.replace(/'/g, "").replace(/\s/g, "");
      expect(fromSql[group], `one list for ${group}`).toBeUndefined();
      fromSql[group] = keys.split(",").map((k) => k.trim().replace(/^'|'$/g, "")).sort(byText);
    }
    const fromCatalog: Record<string, string[]> = {};
    for (const type of Object.keys(CATALOG) as CatalogKey[]) {
      const groups = staffGroupsOf(type);
      if (!groups.length || AFTER_0069.has(type)) continue;
      const key = groups.join(",");
      fromCatalog[key] = [...(fromCatalog[key] ?? []), type];
    }
    for (const keys of Object.values(fromCatalog)) keys.sort(byText);
    expect(fromCatalog["admin"]).toContain("server.backup_overdue");
    expect(fromCatalog["coordinator,admin"]).toEqual(["access_review.reminder"]);
    expect(fromSql).toEqual(fromCatalog);
  });

  test("odd or already moved stored values are handled, and running it again changes nothing", async () => {
    const { db } = get();
    const values: Array<Record<string, unknown>> = [
      {},
      { notificationChannels: null },
      { notificationChannels: {} },
      { notificationChannels: { "job.changed": { personnel: { push: false } }, "message.received": { coordinator: { email: false } } } },
      // A type no longer in the catalog: its staff switch is dropped, the rest kept (settings still refuse the type).
      { notificationChannels: { "gone.type": { staff: { email: false }, personnel: { email: false } } } },
      // Staff next to a staff group is the read-only value a read lists, so it is dropped, as settings read it.
      { notificationChannels: { "message.received": { staff: { email: false }, coordinator: { email: true } } } },
      // Staff on a type with no staff group is dropped, as settings read it.
      { notificationChannels: { "job.changed": { staff: {}, personnel: { push: false } } } },
    ];
    const expected: Array<Record<string, unknown>> = [
      values[0],
      values[1],
      values[2],
      values[3],
      { notificationChannels: { "gone.type": { personnel: { email: false } } } },
      { notificationChannels: { "message.received": { coordinator: { email: true } } } },
      { notificationChannels: { "job.changed": { personnel: { push: false } } } },
    ];
    const rows = await db.insert(settings).values(values.map((value) => ({ value }))).returning({ id: settings.id });
    const ids = rows.map((r) => r.id);
    try {
      for (let run = 0; run < 2; run++) {
        await db.execute(sql.raw(moveStatement()));
        for (const [i, id] of ids.entries()) {
          const [row] = await db.select().from(settings).where(eq(settings.id, id));
          expect(row.value, `row ${i}, run ${run + 1}`).toEqual(expected[i]);
        }
      }
    } finally {
      await db.delete(settings).where(inArray(settings.id, ids));
    }
  });
});
