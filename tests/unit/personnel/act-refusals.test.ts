import { describe, expect, test, vi } from "vitest";

/**
 * A server action whose save the database refuses answers with a message instead of a server error: two office users
 * adding the same name at the same moment both pass the name check, and the second insert hits the unique index
 * (many-user run 2026-12-05). The request context and transaction are stand-ins.
 */
vi.mock("@/ui/shell/request", () => ({
  requestContext: () => Promise.resolve({ actor: { userId: "admin-1", role: "admin" } }),
  runInRequest: (_ctx: unknown, fn: () => unknown) => fn(),
  withTx: (fn: (tx: unknown) => unknown) => fn({}),
}));

const { act } = await import("@/app/(app)/_personnel/result");
const failing = (code: string) => () => Promise.reject(Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("db"), { code }) }));

describe("act", () => {
  test("a duplicate name saved at the same moment by someone else is a message, not a server error", async () => {
    await expect(act(failing("23505"))).resolves.toEqual({ ok: false, error: "That is already in use. Choose a different value." });
  });

  test("a null character the database cannot store is a message, not a server error", async () => {
    await expect(act(failing("22021"))).resolves.toEqual({ ok: false, error: "A value is not in the right format." });
  });

  test("any other failure is still a server error", async () => {
    await expect(act(() => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });
});
