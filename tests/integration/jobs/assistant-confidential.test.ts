import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { jobs, jobTypes, notifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { setConfidential } from "@/domain/jobs/confidential";
import { createJob, listJobs, type JobInput } from "@/domain/jobs/jobs";
import { emit } from "@/domain/notifications/notify";
import { agencyInstant } from "@/domain/time/agency-time";

const RANGE = { from: new Date("2035-01-01T00:00:00Z"), to: new Date("2035-12-31T00:00:00Z") };

describe("an assistant coordinator and confidential details", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let asst: Actor;
  let deputy: Actor;
  let typeId: string;
  let secret: typeof jobs.$inferSelect;

  const input = (extra: Partial<JobInput> = {}): JobInput => ({
    vendorId: f.vendorId,
    locationId: null,
    typeId,
    title: "Governor visit escort",
    description: "Motorcade route",
    notes: null,
    startAt: agencyInstant(2035, 7, 4, 9, 0),
    endAt: agencyInstant(2035, 7, 4, 17, 0),
    rateCents: null,
    positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
    opsPlanRequired: false,
    opsPlanDueAt: null,
    contactName: null,
    contactPhone: null,
    held: false,
    flex: null,
    ...extra,
  });
  const inboxTypes = async (userId: string) => (await get().db.select({ t: notifications.type }).from(notifications).where(eq(notifications.userId, userId))).map((r) => r.t);
  const alert = (userId: string) =>
    get().db.transaction((tx) => emit(tx, { recipients: [userId], type: "invoice.review_waiting", title: "t", body: "b", link: `/jobs/${secret.id}`, jobIds: [secret.id] }));

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "asc");
    typeId = (await db.select().from(jobTypes).limit(1))[0].id;
    asst = (await makeUser(db, "assistant_coordinator", "asc-asst@example.test")).actor;
    deputy = await f.person();
    secret = await f.run((tx) => createJob(f.coord, tx, input({ confidential: true, confidentialReason: "Dignitary protection" })));
  });

  test("an assistant sees every confidential detail and can mark one confidential", async () => {
    const rows = await f.run((tx) => listJobs(asst, tx, RANGE, 1));
    expect(rows.map((r) => r.id)).toContain(secret.id);
    const other = await f.run((tx) => createJob(f.coord, tx, input({ title: "Parade" })));
    const made = await f.run((tx) => setConfidential(asst, tx, other.id, true, "VIP"));
    expect(made.confidential).toBe(true);
  });

  test("a confidential alert reaches an assistant who is not on the detail", async () => {
    await alert(asst.userId);
    expect(await inboxTypes(asst.userId)).toContain("invoice.review_waiting");
  });

  test("a deputy not on the detail still gets no confidential alert", async () => {
    await alert(deputy.userId);
    expect(await inboxTypes(deputy.userId)).toEqual([]);
  });
});
