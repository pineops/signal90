import { beforeAll, describe, expect, test } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { count, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { files, jobs, vendorUsers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { UPLOAD_LIMIT } from "@/domain/auth/rate-limits";
import { ValidationError } from "@/domain/errors";
import { storeFile, takeUpload } from "@/domain/files/files";
import { addDeputyDocument } from "@/domain/jobs/attachments";
import { addAgreedOpsPlan } from "@/domain/ops-plans/ops-plans";
import { uploadW9, uploadW9For } from "@/domain/w9/w9";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("upload limit ".repeat(20))]);
const pdf = (filename: string) => ({ body: PDF, filename, contentType: "application/pdf" });
const HOUR = 3_600_000;

describe("hourly upload allowance for deputies and vendor logins (owner decision 2026-12-21)", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-upload-limit-"));
    fx = await setupFixture(get().db, "uplim");
  });

  /** Uses up `n` places of the actor's allowance at `nowMs`, each in its own committed transaction. */
  const spend = async (actor: Actor, n: number, nowMs = Date.now()) => {
    for (let i = 0; i < n; i++) await get().db.transaction((tx) => takeUpload(actor, tx, nowMs));
  };
  const fileCount = async () => (await get().db.select({ n: count() }).from(files))[0].n;

  test("the allowance is 30 an hour and starts again once the hour from the first upload ends", async () => {
    expect(UPLOAD_LIMIT).toEqual({ window: 3600, max: 30 });
    const deputy = await fx.person();
    const start = Date.now();
    await spend(deputy, 30, start);
    await expect(get().db.transaction((tx) => takeUpload(deputy, tx, start + 10 * 60_000))).rejects.toThrow("Try again in 50 minutes.");
    const refused = get().db.transaction((tx) => takeUpload(deputy, tx, start + HOUR - 60_000));
    await expect(refused).rejects.toThrow(new ValidationError("You have uploaded 30 files in the last hour. Try again in 1 minute."));
    await expect(get().db.transaction((tx) => takeUpload(deputy, tx, start + HOUR))).resolves.toBeUndefined();
  });

  test("a W-9 past the allowance is refused and stores nothing; another person still uploads", async () => {
    const deputy = await fx.person();
    const other = await fx.person();
    await spend(deputy, 29);
    await get().db.transaction((tx) => uploadW9(deputy, tx, PDF, "w9.pdf"));
    const before = await fileCount();
    await expect(get().db.transaction((tx) => uploadW9(deputy, tx, PDF, "w9.pdf"))).rejects.toThrow(/uploaded 30 files in the last hour/);
    expect(await fileCount()).toBe(before);
    await expect(get().db.transaction((tx) => uploadW9(other, tx, PDF, "w9.pdf"))).resolves.toBeDefined();
  });

  test("a vendor login's documents for deputies count against its allowance", async () => {
    const { row } = await makeUser(get().db, "vendor", "uplim-vendor@example.test");
    await get().db.insert(vendorUsers).values({ userId: row.id, vendorId: fx.vendorId });
    const vendor: Actor = { userId: row.id, role: "vendor", rankId: null, vendorId: fx.vendorId };
    const { job } = await fx.mkJob();
    await spend(vendor, 29);
    await fx.run((tx) => addDeputyDocument(vendor, tx, job.id, { file: pdf("map.pdf") }));
    await expect(fx.run((tx) => addDeputyDocument(vendor, tx, job.id, { file: pdf("map 2.pdf") }))).rejects.toThrow(/uploaded 30 files in the last hour/);
  });

  test("office staff are not counted: they enter documents, ops plans and W-9s for many people", async () => {
    const coord = fx.coord;
    const { job } = await fx.mkJob();
    await get().db.update(jobs).set({ opsPlanRequired: true }).where(eq(jobs.id, job.id));
    const deputy = await fx.person();
    await spend(coord, 35);
    await fx.run((tx) => addDeputyDocument(coord, tx, job.id, { file: pdf("map.pdf") }));
    await fx.run((tx) => addAgreedOpsPlan(coord, tx, job.id, pdf("plan.pdf"), "Agreed by phone"));
    await expect(fx.run((tx) => uploadW9For(coord, tx, deputy.userId, PDF))).resolves.toBeDefined();
  });

  test("a refused or rolled-back upload gives its place back", async () => {
    const deputy = await fx.person();
    await spend(deputy, 29);
    const wrongType = { body: Buffer.from("not a pdf"), filename: "w9.pdf", contentType: "application/pdf" };
    for (let i = 0; i < 3; i++) {
      await expect(get().db.transaction((tx) => storeFile(deputy, tx, { kind: "attachment", ...wrongType }, { only: "pdf" }))).rejects.toThrow(ValidationError);
    }
    await expect(get().db.transaction((tx) => uploadW9(deputy, tx, PDF, "w9.pdf"))).resolves.toBeDefined();
  });

  test("files the app stores itself are not counted", async () => {
    for (let i = 0; i < 35; i++) await get().db.transaction((tx) => takeUpload("system", tx));
    await expect(get().db.transaction((tx) => storeFile("system", tx, { kind: "attachment", ...pdf("seed.pdf") }, { only: "pdf" }))).resolves.toBeDefined();
  });
});
