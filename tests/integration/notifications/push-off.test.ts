import { describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { auditLog, pushSubscriptions } from "@/db/schema";
import { ValidationError } from "@/domain/errors";
import { ownPushEndpoints, subscribePush, unsubscribePush } from "@/domain/notifications/prefs";

describe("turning push off on one device", () => {
  const get = useTestDb();
  const keys = { p256dh: "k", auth: "a" };

  test("deletes only the person's own subscription for that endpoint", async () => {
    const { db } = get();
    const a = await makeUser(db, "personnel", "push-off-a@example.test");
    const b = await makeUser(db, "personnel", "push-off-b@example.test");
    const mine = "https://fcm.googleapis.com/fcm/send/push-off-a";
    const theirs = "https://updates.push.services.mozilla.com/wpush/v2/push-off-b";
    await db.transaction((tx) => subscribePush(a.actor, tx, { endpoint: mine, keys }));
    await db.transaction((tx) => subscribePush(b.actor, tx, { endpoint: theirs, keys }));

    expect(await db.transaction((tx) => unsubscribePush(a.actor, tx, mine))).toBe(true);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.actor.userId))).toEqual([]);

    // Someone else's endpoint: nothing happens and nothing says whose it is.
    expect(await db.transaction((tx) => unsubscribePush(a.actor, tx, theirs))).toBe(false);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, b.actor.userId))).toHaveLength(1);

    await expect(db.transaction((tx) => unsubscribePush(a.actor, tx, ""))).rejects.toThrow(new ValidationError("This push subscription is not valid."));
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "notification.unsubscribePush"), eq(auditLog.actorUserId, a.actor.userId)));
    expect(audits).toHaveLength(1);
    expect(audits[0].after).toEqual({ endpointHost: "fcm.googleapis.com" });
  });

  test("the person's own push endpoints are listed for the switch, no one else's", async () => {
    const { db } = get();
    const a = await makeUser(db, "personnel", "push-list-a@example.test");
    const b = await makeUser(db, "personnel", "push-list-b@example.test");
    await db.transaction((tx) => subscribePush(a.actor, tx, { endpoint: "https://fcm.googleapis.com/fcm/send/list-a", keys }));
    await db.transaction((tx) => subscribePush(b.actor, tx, { endpoint: "https://fcm.googleapis.com/fcm/send/list-b", keys }));
    expect(await db.transaction((tx) => ownPushEndpoints(a.actor, tx))).toEqual(["https://fcm.googleapis.com/fcm/send/list-a"]);
  });
});
