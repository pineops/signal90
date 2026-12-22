import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { closeReport, listReports, markSent, submitReport } from "@/domain/accessibility/reports";

describe("accessibility problem reports", () => {
  const get = useTestDb();
  let deputy: Actor;
  let coordinator: Actor;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    deputy = (await makeUser(db, "personnel", "a11y-deputy@example.test")).actor;
    coordinator = (await makeUser(db, "coordinator", "a11y-coord@example.test")).actor;
    admin = (await makeUser(db, "admin", "a11y-admin@example.test")).actor;
  });
  const tx = <T>(fn: (t: Parameters<Parameters<ReturnType<typeof get>["db"]["transaction"]>[0]>[0]) => Promise<T>) => get().db.transaction(fn);

  test("a deputy reports a problem and an admin sees it, new", async () => {
    const id = await tx((t) => submitReport(t, deputy.userId, { page: "/jobs/7", description: "The map pin cannot be moved with the keyboard." }));
    const rows = await tx((t) => listReports(admin, t));
    const row = rows.find((r) => r.id === id);
    expect(row).toMatchObject({ page: "/jobs/7", description: "The map pin cannot be moved with the keyboard.", status: "new", sentAt: null });
  });

  test("only admins list reports", async () => {
    await expect(tx((t) => listReports(coordinator, t))).rejects.toThrow(ForbiddenError);
    await expect(tx((t) => listReports(deputy, t))).rejects.toThrow(ForbiddenError);
  });

  test("a blank or too long description is refused", async () => {
    await expect(tx((t) => submitReport(t, deputy.userId, { page: "/home", description: "   " }))).rejects.toThrow(ValidationError);
    await expect(tx((t) => submitReport(t, deputy.userId, { page: "/home", description: "x".repeat(4001) }))).rejects.toThrow(ValidationError);
  });

  test("a field that is not text gets a message, not a server error (the action can be posted anything)", async () => {
    const bad = (input: unknown) => tx((t) => submitReport(t, deputy.userId, input as { page: string; description: string }));
    await expect(bad({ page: "/home", description: 7 })).rejects.toThrow(ValidationError);
    await expect(bad({ page: "/home", description: null })).rejects.toThrow(ValidationError);
    await expect(bad({ page: ["/home"], description: "The menu traps focus." })).rejects.toThrow(ValidationError);
    await expect(bad(null)).rejects.toThrow(ValidationError);
  });

  test("marking a report sent records when, and closing it closes it", async () => {
    const id = await tx((t) => submitReport(t, deputy.userId, { page: "/profile", description: "Contrast is low on the chips." }));
    await tx((t) => markSent(admin, t, id));
    let row = (await tx((t) => listReports(admin, t))).find((r) => r.id === id)!;
    expect(row.status).toBe("sent");
    expect(row.sentAt).toBeInstanceOf(Date);
    await tx((t) => closeReport(admin, t, id));
    row = (await tx((t) => listReports(admin, t))).find((r) => r.id === id)!;
    expect(row.status).toBe("closed");
    await expect(tx((t) => markSent(coordinator, t, id))).rejects.toThrow(ForbiddenError);
  });

  test("a stale Mark as sent cannot reopen a report another admin closed", async () => {
    const id = await tx((t) => submitReport(t, deputy.userId, { page: "/calendar", description: "The month grid skips a day." }));
    await tx((t) => closeReport(admin, t, id));
    await expect(tx((t) => markSent(admin, t, id))).rejects.toThrow(ValidationError);
    const row = (await tx((t) => listReports(admin, t))).find((r) => r.id === id)!;
    expect(row.status).toBe("closed");
    expect(row.sentAt).toBeNull();
  });
});
