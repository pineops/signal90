import { sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";

// The test database stores text as the server's does (UTF-8), on Windows too, where initdb would otherwise pick the
// system code page (WIN1252) and turn characters the server stores into errors (upload fuzzing, 2026-12-05).
describe("the test database", () => {
  const get = useTestDb();

  test("the test database is UTF-8 and stores any character the server does", async () => {
    const { db } = get();
    const [row] = (await db.execute(sql`select current_setting('server_encoding') as enc, ${"invoice\u202Efdp.exe \uFFFD \u{1F600}"}::text as text`)).rows as { enc: string; text: string }[];
    expect(row.enc).toBe("UTF8");
    expect(row.text).toBe("invoice\u202Efdp.exe \uFFFD \u{1F600}");
  });
});
