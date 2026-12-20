import { describe, expect, test } from "vitest";
import { isBusy, LOCK_BUSY_MESSAGE, pgCode, refusalMessage, whenBusy } from "@/lib/db-errors";
import { shownMessage, ValidationError } from "@/domain/errors";

describe("database errors", () => {
  test("reads the Postgres code through the query wrapper's cause", () => {
    const driver = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    const wrapped = Object.assign(new Error("Failed query"), { cause: driver });
    expect(pgCode(wrapped)).toBe("55P03");
    expect(pgCode(new Error("plain"))).toBeNull();
  });

  test("a lock timeout or a deadlock is a busy row to try again; other errors are not", () => {
    expect(isBusy(Object.assign(new Error("Failed query"), { cause: { code: "55P03" } }))).toBe(true);
    expect(isBusy(Object.assign(new Error("Failed query"), { cause: { code: "40P01" } }))).toBe(true);
    expect(isBusy(Object.assign(new Error("dup"), { code: "23505" }))).toBe(false);
    expect(LOCK_BUSY_MESSAGE).toBe("Someone else is saving this right now. Try again.");
  });

  test("a screen shows a domain error's message or the busy message; anything else is a real failure", () => {
    expect(shownMessage(new ValidationError("Enter a reason."))).toBe("Enter a reason.");
    expect(shownMessage(Object.assign(new Error("Failed query"), { cause: { code: "55P03" } }))).toBe(LOCK_BUSY_MESSAGE);
    expect(shownMessage(new Error("boom"))).toBeNull();
  });

  test("a value the database refuses (a duplicate, a missing reference, a null character) has a message; other failures do not", () => {
    const refused = (code: string) => refusalMessage(Object.assign(new Error("Failed query"), { cause: { code } }));
    expect(refused("23505")).toBe("That is already in use. Choose a different value.");
    expect(refused("23503")).toBe("A record this refers to does not exist.");
    expect(refused("23514")).toBe("A value is missing or not allowed.");
    expect(refused("22P02")).toBe("A value is not in the right format.");
    expect(refused("22021")).toBe("A value is not in the right format.");
    expect(refused("55P03")).toBeNull();
    expect(refusalMessage(new Error("boom"))).toBeNull();
    expect(shownMessage(Object.assign(new Error("Failed query"), { cause: { code: "23505" } }))).toBe("That is already in use. Choose a different value.");
  });

  test("whenBusy turns a busy row into the caller's own error and passes everything else through", async () => {
    const busy = () => Promise.reject(Object.assign(new Error("Failed query"), { cause: { code: "40P01" } }));
    await expect(whenBusy(busy, () => new Error("try again"))).rejects.toThrow("try again");
    await expect(whenBusy(() => Promise.reject(new Error("boom")), () => new Error("try again"))).rejects.toThrow("boom");
    await expect(whenBusy(() => Promise.resolve(7), () => new Error("try again"))).resolves.toBe(7);
  });
});
