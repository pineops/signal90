import { describe, expect, test } from "vitest";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { errorForLog } from "@/lib/log-error";

describe("errorForLog", () => {
  test("a failed query keeps the SQL and the driver's code and message, never the params", () => {
    const pg = Object.assign(new Error('duplicate key value violates unique constraint "users_email_unique"'), { name: "error", code: "23505" });
    const err = new DrizzleQueryError("insert into users (name, email) values ($1, $2)", ["Pat Example", "pat@example.test"], pg);
    const line = errorForLog(err);
    expect(line).toBe('Error: Failed query: insert into users (name, email) values ($1, $2); caused by error [23505]: duplicate key value violates unique constraint "users_email_unique"');
    expect(line).not.toContain("pat@example.test");
    expect(line).not.toContain("params");
  });

  test("a plain error, a string and anything else", () => {
    expect(errorForLog(new TypeError("x is not a function"))).toBe("TypeError: x is not a function");
    expect(errorForLog("Failed query: select 1\nparams: secret")).toBe("Failed query: select 1");
    expect(errorForLog({ email: "pat@example.test" })).toBe("Unknown error");
  });
});
