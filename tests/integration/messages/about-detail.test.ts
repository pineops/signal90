import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { call, sessionToken, bearer } from "../api/helpers";
import { sql } from "drizzle-orm";
import { assignments, jobs, messageRecipients, notifications, pushSubscriptions, spotOffers } from "@/db/schema";
import { decodeNotifyJob, type NotifyJob } from "@/domain/notifications/notify";
import { NOTIFY_EMAIL_QUEUE, NOTIFY_PUSH_QUEUE } from "@/jobs/boss";
import { notificationPrefs } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { linkableDetails, sendMessage } from "@/domain/messages/messages";
import { POST as postMessage } from "@/app/api/v1/messages/route";

const NOW = new Date("2035-02-01T12:00:00Z");

describe("the About a detail link on a message", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;
  let other: Actor;
  let reader: Actor;
  let mine: { jobId: string };
  let offered: { jobId: string };
  let theirs: { jobId: string };
  let past: { jobId: string };
  let backupOnly: { jobId: string };

  const on = async (who: Actor, status: "signed_up" | "pending_short" | "backup", job?: { job: { id: string }; positionId: string }) => {
    const j = job ?? (await f.mkJob({ count: 3 }));
    const [a] = await get().db.insert(assignments).values({ jobId: j.job.id, jobPositionId: j.positionId, userId: who.userId, status }).returning();
    return { jobId: j.job.id, positionId: j.positionId, assignmentId: a.id };
  };

  beforeAll(async () => {
    f = await setupFixture(get().db, "about");
    deputy = await f.person();
    other = await f.person();
    reader = await f.person();
    mine = await on(deputy, "signed_up");
    const o = await on(deputy, "backup");
    await get().db.insert(spotOffers).values({ jobPositionId: o.positionId, mode: "sequential", offeredToAssignmentId: o.assignmentId, endsAt: new Date("2035-12-01T00:00:00Z") });
    offered = o;
    backupOnly = await on(deputy, "backup");
    theirs = await on(other, "signed_up");
    past = await on(deputy, "signed_up");
    await get().db.update(jobs).set({ startAt: new Date("2025-01-01T17:00:00Z"), endAt: new Date("2025-01-01T23:00:00Z") }).where(eq(jobs.id, past.jobId));
  });

  const send = (actor: Actor, jobId: string) =>
    get().db.transaction((tx) => sendMessage(actor, tx, { audiences: [{ kind: "users", userIds: [reader.userId] }], subject: "About it", body: "A question.", jobId }, NOW));

  test("a deputy is offered only details they are signed up, pending or offered a spot on, that have not ended", async () => {
    const ids = (await get().db.transaction((tx) => linkableDetails(deputy, tx, NOW))).map((d) => d.id);
    expect(ids).toContain(mine.jobId);
    expect(ids).toContain(offered.jobId);
    expect(ids).not.toContain(backupOnly.jobId);
    expect(ids).not.toContain(theirs.jobId);
    expect(ids).not.toContain(past.jobId);
  });

  test("staff are offered any detail that has not ended, never a past one", async () => {
    const ids = (await get().db.transaction((tx) => linkableDetails(f.coord, tx, NOW))).map((d) => d.id);
    expect(ids).toEqual(expect.arrayContaining([mine.jobId, theirs.jobId, backupOnly.jobId]));
    expect(ids).not.toContain(past.jobId);
  });

  test("a deputy cannot link another person's detail or a past detail; their own works", async () => {
    await expect(send(deputy, theirs.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(send(deputy, past.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await send(deputy, mine.jobId)).jobId).toBe(mine.jobId);
    await expect(send(f.coord, past.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await send(f.coord, theirs.jobId)).jobId).toBe(theirs.jobId);
  });

  test("the API refuses both as well", async () => {
    const token = await sessionToken(get().db, deputy.userId);
    for (const jobId of [theirs.jobId, past.jobId]) {
      const res = await call(postMessage, "/api/v1/messages", {
        method: "POST",
        headers: { ...bearer(token), "content-type": "application/json" },
        body: JSON.stringify({ audiences: [{ kind: "coordinators" }], subject: "About it", body: "A question.", jobId }),
      });
      expect(res.status, jobId).toBe(403);
    }
    expect(await get().db.select().from(messageRecipients).where(eq(messageRecipients.userId, other.userId))).toHaveLength(0);
  });

  test("the roster audience follows the same rule, in the service and the API", async () => {
    const roster = (actor: Actor, jobId: string) =>
      get().db.transaction((tx) => sendMessage(actor, tx, { audiences: [{ kind: "job", jobId }], subject: "Roster", body: "Hello." }, NOW));
    await expect(roster(deputy, theirs.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(roster(deputy, past.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(roster(deputy, backupOnly.jobId)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await roster(f.coord, theirs.jobId)).recipientCount).toBe(1);
    const token = await sessionToken(get().db, deputy.userId);
    const res = await call(postMessage, "/api/v1/messages", {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ audiences: [{ kind: "job", jobId: theirs.jobId }], subject: "Roster", body: "Hello." }),
    });
    expect(res.status).toBe(403);
    expect(await get().db.select().from(messageRecipients).where(eq(messageRecipients.userId, other.userId))).toHaveLength(1);
  });

  test("a message about a confidential detail reaches everyone picked, and its push says only the date", async () => {
    const secret = await on(deputy, "signed_up");
    await get().db.update(jobs).set({ confidential: true }).where(eq(jobs.id, secret.jobId));
    await get().db.insert(pushSubscriptions).values({ userId: reader.userId, endpoint: `https://fcm.googleapis.com/fcm/send/${reader.userId}`, keys: { p256dh: "k", auth: "a" } });
    await get().db.insert(notificationPrefs).values({ userId: reader.userId, type: "message.received", email: true, push: true });
    await get().db.execute(sql`delete from pgboss.job where name in (${NOTIFY_PUSH_QUEUE}, ${NOTIFY_EMAIL_QUEUE})`);
    await get().db.transaction((tx) => sendMessage(f.coord, tx, { audiences: [{ kind: "users", userIds: [reader.userId] }], subject: "Secret subject", body: "Secret body.", jobId: secret.jobId }, NOW));
    // The reader is not on the detail, but the coordinator picked them: the message still reaches them.
    expect((await get().db.select().from(notifications).where(eq(notifications.userId, reader.userId))).some((n) => n.title === "Secret subject")).toBe(true);
    const rows = (await get().db.execute(sql`select data from pgboss.job where name = ${NOTIFY_PUSH_QUEUE}`)).rows as Array<{ data: NotifyJob }>;
    const pushes = rows.map((r) => decodeNotifyJob(r.data)).filter((c) => c.userId === reader.userId);
    expect(pushes).toHaveLength(1);
    // Not the subject, and not the detail's date either: the reader is not on it.
    expect(pushes[0]).toMatchObject({ title: "New message", body: "You have a new message. Open Signal 90 to read it." });
    // The email too: no subject, no date, not even that a confidential detail exists.
    const emails = ((await get().db.execute(sql`select data from pgboss.job where name = ${NOTIFY_EMAIL_QUEUE}`)).rows as Array<{ data: NotifyJob }>)
      .map((r) => decodeNotifyJob(r.data))
      .filter((c) => c.userId === reader.userId);
    expect(emails).toHaveLength(1);
    const mail = JSON.stringify(emails[0].rendered);
    expect(mail).not.toMatch(/Secret|onfidential|2035/);
  });
});
