import { beforeAll, describe, expect, test } from "vitest";
import { makeUser } from "../users/helpers";
import { ranks, savedReports, seasons } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { accessReviewOverview } from "@/domain/admin/views";
import { listAudit } from "@/domain/audit/audit";
import { searchAudit } from "@/domain/audit/search";
import { createSeason, seasonsForReports } from "@/domain/caps/seasons";
import { coordinatorTodo } from "@/domain/coordinator/views";
import { loadMessage, saveMessage } from "@/domain/email-messages/store";
import { ForbiddenError } from "@/domain/errors";
import { createJobType, createPositionType } from "@/domain/jobs/job-types";
import { createQualification } from "@/domain/jobs/qualifications";
import { saveAgencyNotifications } from "@/domain/notifications/agency";
import { createRank } from "@/domain/ranks/ranks";
import { exportReport, runReport, type ReportSpec } from "@/domain/reports/engine";
import { exportSavedReport, listSavedReports, runSavedReport, saveReport } from "@/domain/reports/saved";
import { updateSettings } from "@/domain/settings/settings";
import { saveShiftTeam, shiftChoices } from "@/domain/shifts/manage";
import { startAccessReview } from "@/domain/users/access-review";
import { deleteStoredW9Files } from "@/domain/w9/stored-files";
import { useTestDb } from "../../setup/test-db";

/** Thrown to roll a test's transaction back, so each call starts from the same data. */
class Rollback extends Error {}

type Call = (actor: Actor, tx: Tx) => Promise<unknown>;

/** Owner decision 3: agency-wide services refuse an assistant coordinator, whatever page or action calls them. */
const AGENCY_SERVICES: Array<[string, Call]> = [
  ["startAccessReview", (a, tx) => startAccessReview(tx, new Date(), a)],
  ["accessReviewOverview", (a, tx) => accessReviewOverview(a, tx)],
  ["updateSettings (rules key)", (a, tx) => updateSettings(a, tx, { vendorMinNoticeHours: 48 })],
  [
    "saveEmailMessage",
    async (a, tx) => {
      const m = await loadMessage(tx, "job.changed");
      return saveMessage(a, tx, "job.changed", { subject: m.subject, body: m.body });
    },
  ],
  ["listAudit", (a, tx) => listAudit(a, tx, {}, 1)],
  ["searchAudit", (a, tx) => searchAudit(a, tx, {}, 1)],
  ["saveAgencyNotifications", (a, tx) => saveAgencyNotifications(a, tx, { "job.changed": { personnel: { email: true } } })],
  ["createQualification", (a, tx) => createQualification(a, tx, { name: "Gating test flag" })],
  [
    "saveSeason",
    async (a, tx) => {
      await tx.delete(seasons);
      return createSeason(a, tx, { name: "Gating season", startMonthDay: "05-01", endMonthDay: "09-30", rollingCapMinutes: null, weekCapMinutes: null, monthCapMinutes: null });
    },
  ],
  ["saveShiftTeam", (a, tx) => saveShiftTeam(a, tx, { name: "Gating team", cycle: "1100", anchorDate: "2026-01-05" })],
  ["createRank", (a, tx) => createRank(a, tx, { name: "Gating rank", sortOrder: 99 })],
  ["deleteStoredW9Files", (a, tx) => deleteStoredW9Files(a, tx, { zipChecked: true })],
  [
    "createPositionType",
    async (a, tx) => {
      const [rank] = await tx.select({ id: ranks.id }).from(ranks).limit(1);
      return createPositionType(a, tx, { name: "Gating position", eligibleRankIds: [rank.id], requiredQualificationIds: [], isIncidentCommander: false, vendorRequestable: false });
    },
  ],
  ["createJobType", (a, tx) => createJobType(a, tx, { name: "Gating job type" })],
];

describe("agency-wide services and an assistant coordinator", () => {
  const get = useTestDb();
  let asst: Actor;
  let coord: Actor;
  let admin: Actor;

  /** Runs `fn` in a transaction that is always rolled back; returns its value or rethrows its error. */
  async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    let value: T | undefined;
    try {
      await get().db.transaction(async (tx) => {
        value = await fn(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return value as T;
  }

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    asst = (await makeUser(db, "assistant_coordinator", "gate-asst@example.test", {}, { w9: false })).actor;
    coord = (await makeUser(db, "coordinator", "gate-coord@example.test", {}, { w9: false })).actor;
    admin = (await makeUser(db, "admin", "gate-admin@example.test", {}, { w9: false })).actor;
    // Kept outside Signal 90, so deleting the stored W-9 files is a valid call.
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage: "outside", w9Email: "w9@example.test" }));
  });

  test.each(AGENCY_SERVICES)("%s refuses an assistant", async (_name, call) => {
    await expect(rolledBack((tx) => call(asst, tx))).rejects.toThrow(ForbiddenError);
  });

  test.each(AGENCY_SERVICES)("%s still works for a coordinator", async (_name, call) => {
    await expect(rolledBack((tx) => call(coord, tx))).resolves.toBeDefined();
  });

  test("an assistant reads shift choices and report seasons", async () => {
    await expect(rolledBack((tx) => shiftChoices(tx))).resolves.toBeDefined();
    await expect(rolledBack((tx) => seasonsForReports(asst, tx))).resolves.toBeDefined();
  });

  test("a deputy cannot read report seasons", async () => {
    const deputy = (await makeUser(get().db, "personnel", "gate-dep@example.test", {}, { w9: false })).actor;
    await expect(rolledBack((tx) => seasonsForReports(deputy, tx))).rejects.toThrow(ForbiddenError);
  });

  test("To-do shows the open access review to coordinators and admins, not to an assistant", async () => {
    const todo = (actor: Actor) =>
      rolledBack(async (tx) => {
        await startAccessReview(tx, new Date(), "system");
        return (await coordinatorTodo(actor, tx)).accessReview;
      });
    await expect(todo(asst)).resolves.toBeNull();
    await expect(todo(coord)).resolves.toMatchObject({ total: expect.any(Number) });
    await expect(todo(admin)).resolves.toMatchObject({ total: expect.any(Number) });
  });

  describe("the Audit log report", () => {
    const spec: ReportSpec = { dataset: "audit", from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-12-31T00:00:00Z"), groupBy: ["action"], measures: ["count"], filters: {} };
    /** A saved Audit log report owned by `actor`, written directly (an assistant may have saved one as a coordinator). */
    const savedAudit = async (actor: Actor, tx: Tx) => (await tx.insert(savedReports).values({ ownerUserId: actor.userId, name: "Audit by action", spec: { ...spec, from: undefined, to: undefined } }).returning())[0].id;

    test("an assistant cannot run, export or save it", async () => {
      await expect(rolledBack((tx) => runReport(asst, tx, spec))).rejects.toThrow(ForbiddenError);
      await expect(rolledBack((tx) => exportReport(asst, tx, spec, "csv"))).rejects.toThrow(ForbiddenError);
      await expect(rolledBack((tx) => saveReport(asst, tx, "Audit", spec))).rejects.toThrow(ForbiddenError);
    });

    test("an assistant does not see or run a saved Audit log report", async () => {
      const period = { from: spec.from, to: spec.to };
      await expect(
        rolledBack(async (tx) => {
          await savedAudit(asst, tx);
          return (await listSavedReports(asst, tx)).filter((r) => r.name === "Audit by action").length;
        }),
      ).resolves.toBe(0);
      await expect(rolledBack(async (tx) => runSavedReport(asst, tx, await savedAudit(asst, tx), period))).rejects.toThrow(ForbiddenError);
      await expect(rolledBack(async (tx) => exportSavedReport(asst, tx, await savedAudit(asst, tx), period, "csv"))).rejects.toThrow();
    });

    test("a coordinator still runs, exports, saves and lists it", async () => {
      await expect(rolledBack((tx) => runReport(coord, tx, spec))).resolves.toBeDefined();
      await expect(rolledBack((tx) => exportReport(coord, tx, spec, "csv"))).resolves.toBeDefined();
      await expect(rolledBack((tx) => saveReport(coord, tx, "Audit", spec))).resolves.toBeDefined();
      await expect(
        rolledBack(async (tx) => {
          await savedAudit(coord, tx);
          return (await listSavedReports(coord, tx)).filter((r) => r.name === "Audit by action").length;
        }),
      ).resolves.toBe(1);
    });
  });
});
