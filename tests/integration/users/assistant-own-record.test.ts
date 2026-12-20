import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "./helpers";
import { HOUR, setupFixture } from "../assignments/helpers";
import { addressReviews, assignments, files, invoiceEvents, invoices, jobChangeRequests, jobs, qualifications, shiftTeams, shiftTimes, users, w9s } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { approveAddressReview } from "@/domain/addresses/review";
import { assignPerson, liftVendorRestriction, markNoShow, removePerson, restrictFromVendor } from "@/domain/assignments/coordinator";
import { cancelSignup } from "@/domain/assignments/cancel";
import { assignReplacement, offerSpot } from "@/domain/assignments/giveaway";
import { confirmPendingShortTick, eligibilityFor, joinBackup, lockUser, signUp } from "@/domain/assignments/signup";
import { OWN_REQUEST } from "@/domain/auth/roles";
import { overrideBillingLock } from "@/domain/billing/lock";
import { applyResponsibility, coordinatorCloseInvoice } from "@/domain/billing/payments";
import { flagOverview } from "@/domain/admin/views";
import { coordinatorTodo } from "@/domain/coordinator/views";
import { RuleViolation } from "@/domain/errors";
import { createInvoice } from "@/domain/invoices/invoices";
import { approveInvoice, editInvoice, resendInvoice, sendApprovedInvoice, sendBackInvoice } from "@/domain/invoices/review";
import { decideQualificationRequest, requestQualification } from "@/domain/jobs/qualifications";
import { cancelJob, getJob } from "@/domain/jobs/jobs";
import { addIssueNote, closeIssue, getPaymentIssue, reportNonPayment, setIssueWaitingOn } from "@/domain/payment-issues/issues";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { setUserShift } from "@/domain/shifts/manage";
import { approveSignupRequest, denySignupRequest, requestSignup } from "@/domain/shifts/requests";
import { approveShiftRequest, denyShiftRequest, requestShift } from "@/domain/shifts/shift-requests";
import { updateOwnContact } from "@/domain/users/contact";
import { approveHireDateRequest, denyHireDateRequest, requestHireDate, setHireDate } from "@/domain/users/hire-date";
import { updateMailingAddressFor } from "@/domain/users/staff-access";
import { liftSuspension, suspendUser } from "@/domain/users/suspension";
import { updateUser } from "@/domain/users/users";
import { approveJobChange, approveRequest, cancelOrRequest, declineJobChange, declineRequest, waiveLateCancelPay } from "@/domain/vendor-portal/requests";
import { recordW9Received } from "@/domain/w9/received";
import { reviewW9 } from "@/domain/w9/w9";

const NOW = new Date("2035-01-02T15:00:00Z");
const AFTER = new Date("2036-03-01T15:00:00Z");


/** To-do is rendered as the assistant: the shell gives the page this actor and runs its reads in the test database. */
const session = vi.hoisted(() => ({
  actor: null as unknown as Actor,
  run: null as unknown as (fn: (tx: Tx) => Promise<unknown>) => Promise<unknown>,
}));
vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve({ actor: session.actor, profile: { name: "Pat Example" } }) }));
vi.mock("@/ui/shell/request", () => ({ withTx: (fn: (tx: Tx) => Promise<unknown>) => session.run(fn) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  redirect: vi.fn(),
  forbidden: vi.fn(),
  notFound: () => {
    throw new Error("not found");
  },
}));
const { default: TodoPage } = await import("@/app/(app)/coordinate/page");
describe("an assistant coordinator's own record", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  /** A second assistant coordinator, who decides what the first cannot. */
  let other: Actor;
  let workTeam = "";
  let dayTime = "";
  let flagId = "";
  let seq = 0;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "aor");
    admin = (await makeUser(db, "admin", "aor-admin@example.test")).actor;
    other = await assistant();
    // mkJob details run 5 PM to 11 PM; Alpha works 4 PM to 8 PM every day.
    const [team] = await db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [time] = await db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [flag] = await db.insert(qualifications).values({ name: "Own record flag" }).returning();
    workTeam = team.id;
    dayTime = time.id;
    flagId = flag.id;
  });

  async function assistant(): Promise<Actor> {
    const rankId = f.rank["Deputy Sheriff"];
    const { actor } = await makeUser(get().db, "assistant_coordinator", `aor-asst${seq++}@example.test`, { rankId });
    return { ...actor, rankId };
  }
  const onWorkShift = (a: Actor) => get().db.update(users).set({ shiftTeamId: workTeam, shiftTimeId: dayTime }).where(eq(users.id, a.userId));
  const askShift = (a: Actor) => f.run((tx) => requestShift(a, tx, { shiftTeamId: workTeam, shiftTimeId: dayTime, wantedOn: "2035-01-04" }, NOW));
  const wv = async () => (await f.run((tx) => getSettings(tx))).signupWarningVersion;
  /** A one-spot detail with its clock 72 hours before it starts. */
  async function detail() {
    const d = await f.mkJob();
    return { ...d, now: new Date(d.job.startAt.getTime() - 72 * HOUR) };
  }
  async function invoiceFor(payee: Actor, status: "pending_review" | "sent") {
    const { job, positionId } = await f.mkJob();
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: payee.userId, status: "billed" }).returning();
    const inv = await f.run((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 360, rateCents: 7000, status }));
    if (status === "sent") {
      const since = new Date("2036-02-01T15:00:00Z");
      await get().db.update(invoices).set({ sentAt: since }).where(eq(invoices.id, inv.id));
      await f.run((tx) => applyResponsibility(tx, inv.id, since));
    }
    return inv;
  }

  test("sends their date of hire for approval and cannot set it themselves", async () => {
    const asst = await assistant();
    await expect(f.run((tx) => requestHireDate(asst, tx, { hireDate: "2015-03-01" }, NOW))).resolves.toMatchObject({ status: "open" });
    await expect(f.run((tx) => setHireDate(asst, tx, asst.userId, "2015-03-01", NOW))).rejects.toThrow("Your date of hire goes through approval. Send it on Profile.");
    await expect(f.run((tx) => requestHireDate(f.coord, tx, { hireDate: "2015-03-01" }, NOW))).rejects.toThrow(
      "Only deputies and assistant coordinators send their date of hire for approval. Set your own on your user page.",
    );
  });

  test("cannot decide their own date of hire, shift, sign-up or flag request; another assistant can", async () => {
    const asst = await assistant();
    const hire = await f.run((tx) => requestHireDate(asst, tx, { hireDate: "2015-03-01" }, NOW));
    await expect(f.run((tx) => approveHireDateRequest(asst, tx, hire.id, {}, NOW))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => denyHireDateRequest(asst, tx, hire.id, {}, NOW))).rejects.toThrow(OWN_REQUEST);
    expect(await f.run((tx) => approveHireDateRequest(other, tx, hire.id, {}, NOW))).toMatchObject({ outcome: "approved" });

    const shift = await askShift(asst);
    await expect(f.run((tx) => approveShiftRequest(asst, tx, shift.id, {}, NOW))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => denyShiftRequest(asst, tx, shift.id, {}, NOW))).rejects.toThrow(OWN_REQUEST);
    expect(await f.run((tx) => approveShiftRequest(other, tx, shift.id, {}, NOW))).toMatchObject({ outcome: "approved" });

    const d = await detail();
    expect((await f.run((tx) => eligibilityFor(asst, tx, d.job.id, d.now))).canRequest).toBe(true);
    const signup = await f.run(async (tx) => requestSignup(asst, tx, d.positionId, { warningVersion: await wv(), now: d.now }));
    await expect(f.run((tx) => approveSignupRequest(asst, tx, signup.id, {}, d.now))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => denySignupRequest(asst, tx, signup.id, {}, d.now))).rejects.toThrow(OWN_REQUEST);
    expect(await f.run((tx) => approveSignupRequest(other, tx, signup.id, {}, d.now))).toMatchObject({ outcome: "approved" });

    const flag = await f.run((tx) => requestQualification(asst, tx, flagId));
    await expect(f.run((tx) => decideQualificationRequest(asst, tx, flag.id, { approve: true }))).rejects.toThrow(OWN_REQUEST);
    expect(await f.run((tx) => decideQualificationRequest(other, tx, flag.id, { approve: true }))).toMatchObject({ status: "approved" });
  });

  test("the decision lists hide Approve and Deny on their own requests", async () => {
    const asst = await assistant();
    const flag = await f.run((tx) => requestQualification(asst, tx, flagId));
    const own = await f.run((tx) => flagOverview(asst, tx));
    expect(own.requests.find((r) => r.id === flag.id)?.canDecide).toBe(false);
    expect((await f.run((tx) => flagOverview(other, tx))).requests.find((r) => r.id === flag.id)?.canDecide).toBe(true);
    await onWorkShift(asst);
    const d = await detail();
    const signup = await f.run(async (tx) => requestSignup(asst, tx, d.positionId, { warningVersion: await wv(), now: d.now }));
    const todo = await f.run((tx) => coordinatorTodo(asst, tx, d.now));
    expect(todo.flagRequests.find((r) => r.id === flag.id)?.userId).toBe(asst.userId);
    expect(todo.signupRequests.find((r) => r.id === signup.id)?.userId).toBe(asst.userId);
  });

  test("To-do shows their own sign-up request with who decides it and no Approve or Deny; another's keeps them", async () => {
    const asst = await assistant();
    const peer = await assistant();
    await onWorkShift(asst);
    await onWorkShift(peer);
    const mine = await detail();
    const theirs = await detail();
    await f.run(async (tx) => requestSignup(asst, tx, mine.positionId, { warningVersion: await wv(), now: mine.now }));
    await f.run(async (tx) => requestSignup(peer, tx, theirs.positionId, { warningVersion: await wv(), now: theirs.now }));
    session.actor = asst;
    session.run = (fn) => get().db.transaction(fn);
    const html = renderToStaticMarkup(await TodoPage());
    const section = html.slice(html.indexOf('id="signup-requests"'));
    // Each row runs from its title (number) to the next row's.
    const row = (n: number) => {
      const at = section.indexOf(`#${n} `);
      expect(at).toBeGreaterThan(-1);
      const next = section.indexOf("<li", at);
      return next === -1 ? section.slice(at) : section.slice(at, next);
    };
    const own = row(mine.job.number);
    expect(own).toContain("Another coordinator or assistant coordinator decides your request.");
    expect(own).not.toMatch(/>Approve<|>Deny</);
    const peerRow = row(theirs.job.number);
    expect(peerRow).toMatch(/>Approve</);
    expect(peerRow).toMatch(/>Deny</);
    expect(peerRow).not.toContain("decides your request");
  });

  test("asks for a shift and cannot set their own", async () => {
    const asst = await assistant();
    await expect(askShift(asst)).resolves.toMatchObject({ status: "open" });
    await expect(f.run((tx) => setUserShift(asst, tx, asst.userId, { shiftTeamId: workTeam, shiftTimeId: dayTime }))).rejects.toThrow(
      "Your shift goes through approval. Ask for it on Profile.",
    );
  });

  test("Require a shift to sign up applies to them, with the deputy's message", async () => {
    const asst = await assistant();
    const d = await detail();
    await f.run((tx) => updateSettings(admin, tx, { shiftRequired: true }));
    try {
      const check = (await f.run((tx) => eligibilityFor(asst, tx, d.job.id, d.now))).checks.find((c) => c.check === "shift_required");
      expect(check).toMatchObject({ ok: false, message: "Set your shift on Profile before you sign up." });
    } finally {
      await f.run((tx) => updateSettings(admin, tx, { shiftRequired: false }));
    }
  });

  test("with their address locked, sending back the stored address unchanged still saves their name", async () => {
    const { db } = get();
    const asst = await assistant();
    const stored = "7 right sample st, miami, FL 33100";
    await db.update(users).set({ mailingAddress: stored }).where(eq(users.id, asst.userId));
    await f.run((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: false }));
    try {
      await expect(f.run((tx) => updateUser(asst, tx, asst.userId, { name: "Renamed Assistant", mailingAddress: stored }))).resolves.toMatchObject({
        name: "Renamed Assistant",
        mailingAddress: stored,
      });
      await expect(f.run((tx) => updateUser(asst, tx, asst.userId, { name: "Renamed Again", mailingAddress: "8 Right Sample St, Miami, FL 33100" }))).rejects.toThrow(
        "Your coordinator manages your mailing address.",
      );
    } finally {
      await f.run((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: true }));
    }
  });

  test("their address locks like a deputy's when staff address self-edit is off", async () => {
    const asst = await assistant();
    await f.run((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: false }));
    try {
      await expect(f.run((tx) => updateOwnContact(asst, tx, { phone: null, mailingAddress: "12 Elm St, Springfield, IL 62701" }))).rejects.toThrow(
        "Your coordinator manages your mailing address.",
      );
      await expect(f.run((tx) => updateMailingAddressFor(asst, tx, asst.userId, "12 Elm St, Springfield, IL 62701"))).rejects.toThrow(
        "Your coordinator manages your mailing address.",
      );
      await f.run((tx) => updateMailingAddressFor(other, tx, asst.userId, "12 Elm St, Springfield, IL 62701"));
    } finally {
      await f.run((tx) => updateSettings(admin, tx, { staffAddressSelfEdit: true }));
    }
  });

  test("an address they keep as entered goes to review, and they cannot approve it themselves", async () => {
    const asst = await assistant();
    await f.run((tx) => updateOwnContact(asst, tx, { phone: null, mailingAddress: "40 Oak Ave, Springfield, IL 62701", mailingCheck: "kept" }));
    const [review] = await get().db.select().from(addressReviews).where(eq(addressReviews.userId, asst.userId));
    expect(review).toMatchObject({ address: "40 Oak Ave, Springfield, IL 62701", decidedAt: null });
    await expect(f.run((tx) => approveAddressReview(asst, tx, review.id, review.address))).rejects.toThrow(OWN_REQUEST);
    await f.run((tx) => approveAddressReview(other, tx, review.id, review.address));
  });

  test("their own address kept as entered on their user page goes to review; staff saving it is final", async () => {
    const asst = await assistant();
    const open = async () => (await get().db.select().from(addressReviews).where(eq(addressReviews.userId, asst.userId))).filter((r) => r.decidedAt === null);
    await f.run((tx) => updateMailingAddressFor(asst, tx, asst.userId, "41 Oak Ave, Springfield, IL 62701", "kept"));
    expect(await open()).toMatchObject([{ address: "41 Oak Ave, Springfield, IL 62701" }]);
    await f.run((tx) => updateMailingAddressFor(asst, tx, asst.userId, "42 Oak Ave, Springfield, IL 62701", "verified"));
    expect(await open()).toEqual([]);
    await f.run((tx) => updateMailingAddressFor(asst, tx, asst.userId, "43 Oak Ave, Springfield, IL 62701", "kept"));
    await f.run((tx) => updateMailingAddressFor(other, tx, asst.userId, "44 Oak Ave, Springfield, IL 62701", "kept"));
    expect(await open()).toEqual([]);
  });

  test("a coordinator saving their own address on their user page is final, as before", async () => {
    await f.run((tx) => updateMailingAddressFor(f.coord, tx, f.coord.userId, "45 Oak Ave, Springfield, IL 62701"));
    const rows = await get().db.select().from(addressReviews).where(eq(addressReviews.userId, f.coord.userId));
    expect(rows.filter((r) => r.decidedAt === null)).toEqual([]);
  });

  test("a restriction from a vendor stops their own work on its details, which stay visible to them", async () => {
    const asst = await assistant();
    const d = await detail();
    const restriction = await f.run((tx) => restrictFromVendor(f.coord, tx, asst.userId, f.vendorId, { reason: "Vendor asked", removeFromFutureDetails: false }));
    const checks = (await f.run((tx) => eligibilityFor(asst, tx, d.job.id, d.now))).checks;
    expect(checks.find((c) => c.check === "vendor_restricted")?.ok).toBe(false);
    await expect(f.run(async (tx) => signUp(asst, tx, d.positionId, { warningVersion: await wv(), now: d.now, jobId: d.job.id }))).rejects.toBeInstanceOf(RuleViolation);
    await expect(f.run((tx) => assignPerson(other, tx, d.positionId, asst.userId, { overrideReason: "Short staffed", notify: false, now: d.now }))).rejects.toThrow(
      "Restricted people cannot be assigned, even with an override.",
    );
    await expect(f.run((tx) => getJob(asst, tx, d.job.id))).resolves.toBeDefined();
    await expect(f.run((tx) => liftVendorRestriction(asst, tx, restriction.id, undefined, d.now))).rejects.toThrow(
      "A coordinator or another assistant coordinator lifts a restriction on you.",
    );
  });

  test("they cannot assign themselves past a failing rule; another assistant can", async () => {
    const asst = await assistant();
    await onWorkShift(asst);
    const d = await detail();
    await expect(f.run((tx) => assignPerson(asst, tx, d.positionId, asst.userId, { overrideReason: "Covering", notify: false, now: d.now }))).rejects.toThrow(
      "A coordinator or another assistant coordinator assigns you past these rules.",
    );
    await expect(f.run((tx) => assignPerson(other, tx, d.positionId, asst.userId, { overrideReason: "Covering", notify: false, now: d.now }))).resolves.toMatchObject({
      userId: asst.userId,
      status: "signed_up",
    });
  });

  // Owner decision 2026-12-11: taking an assistant coordinator off a detail needs a coordinator or admin.
  test("cannot take themselves or another assistant off a detail; a coordinator can, and they still remove a deputy", async () => {
    const asst = await assistant();
    const peer = await assistant();
    const deputy = await f.person();
    const OFF = "A coordinator or admin takes an assistant coordinator off a detail.";
    const signedUp = async (userId: string) => {
      const { job, positionId } = await f.mkJob();
      return (await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId, status: "signed_up" }).returning())[0];
    };
    const own = await signedUp(asst.userId);
    const peers = await signedUp(peer.userId);
    await expect(f.run((tx) => removePerson(asst, tx, own.id, "Leaving early"))).rejects.toThrow(OFF);
    await expect(f.run((tx) => removePerson(asst, tx, peers.id, "Not needed"))).rejects.toThrow(OFF);
    const status = async (id: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    expect([await status(own.id), await status(peers.id)]).toEqual(["signed_up", "signed_up"]);
    await expect(f.run((tx) => removePerson(f.coord, tx, own.id, "Leaving early"))).resolves.toMatchObject({ status: "removed" });
    const deputys = await signedUp(deputy.userId);
    await expect(f.run((tx) => removePerson(asst, tx, deputys.id, "Not needed"))).resolves.toMatchObject({ status: "removed" });
    // A restriction that removes them from the vendor's details is the same removal.
    await expect(f.run((tx) => restrictFromVendor(asst, tx, peer.userId, f.vendorId, { reason: "Vendor asked", removeFromFutureDetails: true }))).rejects.toThrow(OFF);
    expect(await status(peers.id)).toBe("signed_up");
  });

  test("a removal racing a promotion to assistant coordinator waits for it and is refused", async () => {
    const { db } = get();
    const asst = await assistant();
    const deputy = await f.person();
    const { job, positionId } = await f.mkJob();
    const [row] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: deputy.userId, status: "signed_up" }).returning();
    let removal: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await updateUser(f.coord, tx, deputy.userId, { role: "assistant_coordinator" });
      // The removal starts while the promotion is not yet committed, then waits on the person's row until it is.
      removal = f.run((t2) => removePerson(asst, t2, row.id, "Not needed")).then(() => "removed", (e: unknown) => e);
      await Promise.race([removal, waitForLockWaits(db)]);
    });
    expect(await removal).toMatchObject({ message: "A coordinator or admin takes an assistant coordinator off a detail." });
    expect((await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, row.id)))[0].s).toBe("signed_up");
  });

  test("cannot replace an assistant's offered spot, their own included; a coordinator can, and they still replace a deputy's", async () => {
    const asst = await assistant();
    const peer = await assistant();
    const deputy = await f.person();
    const OFF = "A coordinator or admin takes an assistant coordinator off a detail.";
    const offered = async (holder: Actor) => {
      const d = await detail();
      const [a] = await get().db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: holder.userId, status: "signed_up" }).returning();
      await f.run((tx) => offerSpot(holder, tx, a.id, "Family event", d.now));
      return { id: a.id, now: d.now };
    };
    const replace = async (actor: Actor, spot: { id: string; now: Date }) => {
      const taker = await f.person();
      return f.run((tx) => assignReplacement(actor, tx, spot.id, taker.userId, { now: spot.now }));
    };
    const status = async (id: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    const own = await offered(asst);
    const peers = await offered(peer);
    await expect(replace(asst, own)).rejects.toThrow(OFF);
    await expect(replace(asst, peers)).rejects.toThrow(OFF);
    expect([await status(own.id), await status(peers.id)]).toEqual(["signed_up", "signed_up"]);
    await expect(replace(f.coord, own)).resolves.toMatchObject({ status: "signed_up" });
    expect(await status(own.id)).toBe("canceled");
    const deputys = await offered(deputy);
    await expect(replace(asst, deputys)).resolves.toMatchObject({ status: "signed_up" });
    expect(await status(deputys.id)).toBe("canceled");
  });

  test("a plain assign cannot push an assistant's offered spot off a full position; a coordinator's can, and a deputy's offer still goes", async () => {
    const { db } = get();
    const asst = await assistant();
    const peer = await assistant();
    const deputy = await f.person();
    const OFF = "A coordinator or admin takes an assistant coordinator off a detail.";
    const offered = async (holder: Actor, count = 1) => {
      const d = await f.mkJob({ count });
      const now = new Date(d.job.startAt.getTime() - 72 * HOUR);
      const [a] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: holder.userId, status: "signed_up" }).returning();
      await f.run((tx) => offerSpot(holder, tx, a.id, "Family event", now));
      return { id: a.id, positionId: d.positionId, now };
    };
    const assign = async (actor: Actor, spot: { positionId: string; now: Date }) => {
      const taker = await f.person();
      return f.run((tx) => assignPerson(actor, tx, spot.positionId, taker.userId, { notify: false, now: spot.now }));
    };
    const status = async (id: string) => (await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    const peers = await offered(peer);
    await expect(assign(asst, peers)).rejects.toThrow(OFF);
    expect(await status(peers.id)).toBe("signed_up");
    expect(await db.select().from(assignments).where(eq(assignments.jobPositionId, peers.positionId))).toHaveLength(1);
    // With a spot still empty nobody is pushed off, so the assign goes through and the offer stays open.
    const roomy = await offered(peer, 2);
    await expect(assign(asst, roomy)).resolves.toMatchObject({ status: "signed_up" });
    expect(await status(roomy.id)).toBe("signed_up");
    await expect(assign(f.coord, peers)).resolves.toMatchObject({ status: "signed_up" });
    expect(await status(peers.id)).toBe("canceled");
    const deputys = await offered(deputy);
    await expect(assign(asst, deputys)).resolves.toMatchObject({ status: "signed_up" });
    expect(await status(deputys.id)).toBe("canceled");
  });

  test("approving a sign-up request that would push an assistant's offered spot off is refused; a coordinator's approval goes through", async () => {
    const { db } = get();
    const asst = await assistant();
    const peer = await assistant();
    const OFF = "A coordinator or admin takes an assistant coordinator off a detail.";
    const status = async (id: string) => (await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    /** A full one-spot detail whose holder offers it, and a deputy's request for it (they work a shift that overlaps). */
    const offeredAndRequested = async (holder: Actor) => {
      const d = await detail();
      const [a] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: holder.userId, status: "signed_up" }).returning();
      await f.run((tx) => offerSpot(holder, tx, a.id, "Family event", d.now));
      const deputy = await f.person();
      await onWorkShift(deputy);
      const req = await f.run(async (tx) => requestSignup(deputy, tx, d.positionId, { warningVersion: await wv(), now: d.now }));
      return { held: a.id, req: req.id, now: d.now };
    };
    const peers = await offeredAndRequested(peer);
    await expect(f.run((tx) => approveSignupRequest(asst, tx, peers.req, {}, peers.now))).rejects.toThrow(OFF);
    expect(await status(peers.held)).toBe("signed_up");
    await expect(f.run((tx) => approveSignupRequest(f.coord, tx, peers.req, {}, peers.now))).resolves.toMatchObject({ outcome: "approved" });
    expect(await status(peers.held)).toBe("canceled");
    const deputys = await offeredAndRequested(await f.person());
    await expect(f.run((tx) => approveSignupRequest(asst, tx, deputys.req, {}, deputys.now))).resolves.toMatchObject({ outcome: "approved" });
    expect(await status(deputys.held)).toBe("canceled");
  });

  test("a shorter sign-up an assistant approves cannot push an assistant's offered spot off when it is confirmed", async () => {
    const { db } = get();
    const asst = await assistant();
    const OFF = "A coordinator or admin takes an assistant coordinator off a detail.";
    const status = async (id: string) => (await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    /** A full one-spot detail whose holder offers it, and a deputy's request for a shorter shift on it. */
    const offeredAndRequestedShort = async (holder: Actor) => {
      const d = await detail();
      await db.update(jobs).set({ flexEarliestStartAt: d.job.startAt, flexLatestEndAt: d.job.endAt, flexAllowShorter: true }).where(eq(jobs.id, d.job.id));
      const [a] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: holder.userId, status: "signed_up" }).returning();
      await f.run((tx) => offerSpot(holder, tx, a.id, "Family event", d.now));
      const deputy = await f.person();
      await onWorkShift(deputy);
      const plannedEndAt = new Date(d.job.startAt.getTime() + 2 * HOUR);
      const req = await f.run(async (tx) => requestSignup(deputy, tx, d.positionId, { warningVersion: await wv(), now: d.now, plannedStartAt: d.job.startAt, plannedEndAt }));
      return { held: a.id, req: req.id, now: d.now, confirmAt: new Date(d.job.startAt.getTime() - HOUR) };
    };
    const peers = await offeredAndRequestedShort(await assistant());
    await expect(f.run((tx) => approveSignupRequest(asst, tx, peers.req, {}, peers.now))).rejects.toThrow(OFF);
    expect(await status(peers.held)).toBe("signed_up");
    const byCoord = await f.run((tx) => approveSignupRequest(f.coord, tx, peers.req, {}, peers.now));
    expect(byCoord.outcome === "approved" && byCoord.assignment.status).toBe("pending_short");
    await f.run((tx) => confirmPendingShortTick(peers.confirmAt, tx));
    expect(await status(peers.held)).toBe("canceled");

    const deputys = await offeredAndRequestedShort(await f.person());
    const byAsst = await f.run((tx) => approveSignupRequest(asst, tx, deputys.req, {}, deputys.now));
    expect(byAsst.outcome === "approved" && byAsst.assignment.status).toBe("pending_short");
    await f.run((tx) => confirmPendingShortTick(deputys.confirmAt, tx));
    expect(await status(deputys.held)).toBe("canceled");
  });

  describe("an assistant coordinator's offer when an approved shorter sign-up is confirmed", () => {
    const status = async (id: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    /**
     * A detail with `count` spots open to shorter shifts, `holder` signed up on one (offering it when `offered`), and a
     * deputy's request for a shorter shift.
     */
    async function requestedShort(holder: Actor, count: number, offered = false) {
      const { db } = get();
      const d = await f.mkJob({ count });
      const now = new Date(d.job.startAt.getTime() - 72 * HOUR);
      await db.update(jobs).set({ flexEarliestStartAt: d.job.startAt, flexLatestEndAt: d.job.endAt, flexAllowShorter: true }).where(eq(jobs.id, d.job.id));
      const [held] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: holder.userId, status: "signed_up" }).returning();
      if (offered) await f.run((tx) => offerSpot(holder, tx, held.id, "Family event", now));
      const deputy = await f.person();
      await onWorkShift(deputy);
      const plannedEndAt = new Date(d.job.startAt.getTime() + 2 * HOUR);
      const req = await f.run(async (tx) => requestSignup(deputy, tx, d.positionId, { warningVersion: await wv(), now, plannedStartAt: d.job.startAt, plannedEndAt }));
      return { held: held.id, req: req.id, now, confirmAt: new Date(d.job.startAt.getTime() - HOUR) };
    }
    const approve = async (by: Actor, r: { req: string; now: Date }) => {
      const out = await f.run((tx) => approveSignupRequest(by, tx, r.req, {}, r.now));
      if (out.outcome !== "approved") throw new Error("Not approved.");
      expect(out.assignment.status).toBe("pending_short");
      return out.assignment.id;
    };
    const confirm = (r: { confirmAt: Date }) => f.run((tx) => confirmPendingShortTick(r.confirmAt, tx));

    test("an offer opened after an assistant approved is not taken over, whatever the agency rule; the sign-up takes the empty spot", async () => {
      await f.run((tx) => updateSettings(admin, tx, { giveawayTakeover: "take_over_first" }));
      try {
        const holder = await assistant();
        const r = await requestedShort(holder, 2);
        const pending = await approve(await assistant(), r);
        await f.run((tx) => offerSpot(holder, tx, r.held, "Family event", r.now));
        await confirm(r);
        expect([await status(r.held), await status(pending)]).toEqual(["signed_up", "signed_up"]);
      } finally {
        await f.run((tx) => updateSettings(admin, tx, { giveawayTakeover: "fill_empty_first" }));
      }
    });

    test("a giver made an assistant after an assistant approved keeps the spot; with no other spot the sign-up is declined", async () => {
      const holder = await f.person();
      const r = await requestedShort(holder, 1, true);
      const pending = await approve(await assistant(), r);
      await f.run((tx) => updateUser(admin, tx, holder.userId, { role: "assistant_coordinator" }));
      await confirm(r);
      expect([await status(r.held), await status(pending)]).toEqual(["signed_up", "canceled"]);
      const [row] = await get().db.select({ why: assignments.removalReason }).from(assignments).where(eq(assignments.id, pending));
      expect(row.why).toBe("Filled by full-length sign-ups");
    });

    test("a giver made an assistant after a coordinator approved is still taken over", async () => {
      const holder = await f.person();
      const r = await requestedShort(holder, 1, true);
      const pending = await approve(f.coord, r);
      await f.run((tx) => updateUser(admin, tx, holder.userId, { role: "assistant_coordinator" }));
      await confirm(r);
      expect([await status(r.held), await status(pending)]).toEqual(["canceled", "signed_up"]);
    });
  });

  test("an offer opened while an assistant's plain assign waits is not pushed off; the assign asks for a retry", async () => {
    const { db } = get();
    const asst = await assistant();
    const peer = await assistant();
    const taker = await f.person();
    const d = await detail();
    const [held] = await db.insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: peer.userId, status: "signed_up" }).returning();
    let assign: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      // The assign has read the offers (none yet) and waits on the person it assigns while the peer offers the spot.
      await lockUser(tx, taker.userId);
      assign = f.run((t2) => assignPerson(asst, t2, d.positionId, taker.userId, { notify: false, now: d.now })).then(
        () => "assigned",
        (e: unknown) => e,
      );
      await waitForLockWaits(db);
      await f.run((t3) => offerSpot(peer, t3, held.id, "Family event", d.now));
    });
    expect(await assign).toMatchObject({ message: "Someone offered a spot on this position while you were assigning. Try again." });
    expect((await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, held.id)))[0].s).toBe("signed_up");
  });

  test("withdraw only their own backup place, never another person's", async () => {
    const asst = await assistant();
    const peer = await assistant();
    const deputy = await f.person();
    const d = await detail();
    const warn = { warningVersion: await wv(), now: d.now, jobId: d.job.id };
    await f.run(async (tx) => signUp(await f.person(), tx, d.positionId, warn));
    const own = await f.run((tx) => joinBackup(asst, tx, d.positionId, warn));
    const peers = await f.run((tx) => joinBackup(peer, tx, d.positionId, warn));
    const deputys = await f.run((tx) => joinBackup(deputy, tx, d.positionId, warn));
    for (const id of [peers.id, deputys.id]) {
      await expect(f.run((tx) => cancelSignup(asst, tx, id, "Not needed", d.now))).rejects.toThrow("Only the person on the sign-up can withdraw it.");
    }
    const status = async (id: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, id)))[0].s;
    expect([await status(peers.id), await status(deputys.id)]).toEqual(["backup", "backup"]);
    await expect(f.run((tx) => cancelSignup(asst, tx, own.id, "Plans changed", d.now))).resolves.toMatchObject({ status: "canceled" });
  });

  test("a suspension that takes an assistant off their details needs a coordinator or admin", async () => {
    const { db } = get();
    const asst = await assistant();
    const { job, positionId } = await f.mkJob();
    const [row] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: asst.userId, status: "signed_up" }).returning();
    const remove = { reason: "Pending review", until: null, removeFutureAssignments: true };
    await expect(f.run((tx) => suspendUser(other, tx, asst.userId, remove))).rejects.toThrow("A coordinator or admin takes an assistant coordinator off a detail.");
    const [u] = await db.select({ reason: users.suspensionReason }).from(users).where(eq(users.id, asst.userId));
    expect(u.reason).toBeNull();
    await expect(f.run((tx) => suspendUser(other, tx, asst.userId, { ...remove, removeFutureAssignments: false }))).resolves.toMatchObject({
      suspensionReason: "Pending review",
    });
    await f.run((tx) => suspendUser(f.coord, tx, asst.userId, remove));
    expect((await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, row.id)))[0].s).toBe("removed");
  });

  test("cannot mark themselves a no-show; another assistant can", async () => {
    const { db } = get();
    const asst = await assistant();
    const { job, positionId } = await f.mkJob();
    const [own] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: asst.userId, status: "signed_up" }).returning();
    const started = new Date(job.startAt.getTime() + HOUR);
    await expect(f.run((tx) => markNoShow(asst, tx, own.id, "Did not come", started))).rejects.toThrow(
      "A coordinator or another assistant coordinator marks you as a no-show.",
    );
    expect((await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, own.id)))[0].s).toBe("signed_up");
    await expect(f.run((tx) => markNoShow(other, tx, own.id, "Did not come", started))).resolves.toMatchObject({ status: "no_show" });
  });

  test("cannot lift their own billing lock", async () => {
    const asst = await assistant();
    const until = new Date(AFTER.getTime() + 5 * 86_400_000);
    await expect(f.run((tx) => overrideBillingLock(asst, tx, asst.userId, { reason: "Waiting on vendor", until }, AFTER))).rejects.toThrow(
      "A coordinator or another assistant coordinator lifts your billing lock.",
    );
    await expect(f.run((tx) => overrideBillingLock(other, tx, asst.userId, { reason: "Waiting on vendor", until }, AFTER))).resolves.toMatchObject({ userId: asst.userId });
  });

  test("cannot approve or close their own invoice", async () => {
    const asst = await assistant();
    const pending = await invoiceFor(asst, "pending_review");
    await expect(f.run((tx) => approveInvoice(asst, tx, pending.id, AFTER, { send: false }))).rejects.toThrow(
      "A coordinator or another assistant coordinator approves your invoice.",
    );
    await expect(f.run((tx) => approveInvoice(other, tx, pending.id, AFTER, { send: false }))).resolves.toMatchObject({ status: "approved_unsent" });
    const sent = await invoiceFor(asst, "sent");
    await expect(f.run((tx) => coordinatorCloseInvoice(asst, tx, sent.id, { outcome: "paid", reason: "Paid at the office" }, AFTER))).rejects.toThrow(
      "A coordinator or another assistant coordinator closes your invoice.",
    );
  });

  test("cannot send back their own invoice by canceling its detail with invoices", async () => {
    const { db } = get();
    const asst = await assistant();
    const inv = await invoiceFor(asst, "pending_review");
    const [a] = await db.select({ jobId: assignments.jobId }).from(assignments).where(eq(assignments.id, inv.assignmentId));
    await expect(f.run((tx) => cancelJob(asst, tx, a.jobId, "Event moved", { now: AFTER, cancelInvoices: true }))).rejects.toThrow(
      "A coordinator or another assistant coordinator sends back your invoice.",
    );
    const state = async () => ({
      invoice: (await db.select({ s: invoices.status }).from(invoices).where(eq(invoices.id, inv.id)))[0].s,
      job: (await db.select({ s: jobs.state }).from(jobs).where(eq(jobs.id, a.jobId)))[0].s,
    });
    expect((await state()).invoice).toBe("pending_review");
    expect((await state()).job).not.toBe("canceled");
    await f.run((tx) => cancelJob(other, tx, a.jobId, "Event moved", { now: AFTER, cancelInvoices: true }));
    expect(await state()).toEqual({ invoice: "returned", job: "canceled" });
  });

  test("cannot edit, send back, send or resend their own invoice", async () => {
    const asst = await assistant();
    const pending = await invoiceFor(asst, "pending_review");
    await expect(f.run((tx) => editInvoice(asst, tx, pending.id, { rateCents: 9000, reason: "Raise" }))).rejects.toThrow(
      "A coordinator or another assistant coordinator edits your invoice.",
    );
    await expect(f.run((tx) => sendBackInvoice(asst, tx, pending.id, "Fix the hours", AFTER))).rejects.toThrow(
      "A coordinator or another assistant coordinator sends back your invoice.",
    );
    await f.run((tx) => approveInvoice(other, tx, pending.id, AFTER, { send: false }));
    const SEND = "A coordinator or another assistant coordinator sends your invoice.";
    await expect(f.run((tx) => sendApprovedInvoice(asst, tx, pending.id, AFTER))).rejects.toThrow(SEND);
    const sent = await invoiceFor(asst, "sent");
    await expect(f.run((tx) => resendInvoice(asst, tx, sent.id, {}, AFTER))).rejects.toThrow(SEND);
  });

  test("their own invoice's payment issue shows them what the payee sees, without internal notes", async () => {
    const asst = await assistant();
    const inv = await invoiceFor(asst, "sent");
    const issue = await f.run((tx) => reportNonPayment(asst, tx, inv.id, "Never arrived", new Date("2036-08-01T15:00:00Z")));
    await f.run((tx) => addIssueNote(other, tx, issue.id, "Staff only", "internal", new Date("2036-08-02T09:00:00Z")));
    await f.run((tx) => addIssueNote(other, tx, issue.id, "Calling the vendor", "deputy", new Date("2036-08-02T10:00:00Z")));
    const own = await f.run((tx) => getPaymentIssue(asst, tx, issue.id));
    expect(own.notes.map((n) => n.note)).toEqual(["Calling the vendor"]);
    expect(own.invoice).toBeUndefined();
    expect(own.vendorContact).toBeUndefined();
    expect((await f.run((tx) => getPaymentIssue(other, tx, issue.id))).notes.map((n) => n.note)).toEqual(["Staff only", "Calling the vendor"]);
  });

  test("cannot review or record their own W-9", async () => {
    const { db } = get();
    const asst = await assistant();
    const [file] = await db
      .insert(files)
      .values({ storageKey: `w9/${uuidv7()}`, filename: "W-9.pdf", contentType: "application/pdf", size: 10, encrypted: true, ownerUserId: asst.userId, kind: "w9" })
      .returning();
    await db.update(w9s).set({ current: false }).where(eq(w9s.userId, asst.userId));
    const [pending] = await db.insert(w9s).values({ userId: asst.userId, fileId: file.id, current: true, status: "pending", uploadedAt: NOW }).returning();
    const approve = { decision: "approve" as const, signedOn: "2026-01-15" };
    await expect(f.run((tx) => reviewW9(asst, tx, pending.id, approve, AFTER))).rejects.toThrow("A coordinator or another assistant coordinator reviews your W-9.");
    await expect(f.run((tx) => reviewW9(other, tx, pending.id, approve, AFTER))).resolves.toMatchObject({ status: "approved" });
    await f.run((tx) => updateSettings(admin, tx, { w9Storage: "outside", w9Email: "w9@sheriff.example" }));
    try {
      await expect(f.run((tx) => recordW9Received(asst, tx, asst.userId, "2026-01-15", AFTER))).rejects.toThrow("A coordinator or another assistant coordinator reviews your W-9.");
    } finally {
      await f.run((tx) => updateSettings(admin, tx, { w9Storage: "app", w9Email: "" }));
    }
  });

  test("cannot waive late cancellation pay on a detail they are on", async () => {
    const { db } = get();
    const asst = await assistant();
    const { job, positionId } = await f.mkJob();
    await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: asst.userId, status: "late_canceled" });
    await db.update(jobs).set({ state: "canceled" }).where(eq(jobs.id, job.id));
    await expect(f.run((tx) => waiveLateCancelPay(asst, tx, job.id, "Called off in time"))).rejects.toThrow(
      "A coordinator or another assistant coordinator waives late cancellation pay on a detail you are on.",
    );
    await expect(f.run((tx) => waiveLateCancelPay(other, tx, job.id, "Called off in time"))).resolves.toHaveLength(1);
  });

  test("cannot lift their own suspension", async () => {
    const asst = await assistant();
    await f.run((tx) => suspendUser(other, tx, asst.userId, { reason: "Pending review", until: null, removeFutureAssignments: false }));
    await expect(f.run((tx) => liftSuspension(asst, tx, asst.userId))).rejects.toThrow("A coordinator or another assistant coordinator lifts your suspension.");
    await expect(f.run((tx) => liftSuspension(other, tx, asst.userId))).resolves.toMatchObject({ suspensionReason: null });
  });

  test("cannot change their own suspension by suspending themselves again", async () => {
    const asst = await assistant();
    await f.run((tx) => suspendUser(other, tx, asst.userId, { reason: "Pending review", until: null, removeFutureAssignments: false }));
    const soon = new Date(Date.now() + 60_000);
    await expect(f.run((tx) => suspendUser(asst, tx, asst.userId, { reason: "x", until: soon, removeFutureAssignments: false }))).rejects.toThrow(
      "A coordinator or another assistant coordinator changes your suspension.",
    );
    const [row] = await get().db.select().from(users).where(eq(users.id, asst.userId));
    expect(row).toMatchObject({ suspensionReason: "Pending review", suspendedUntil: null });
    await expect(f.run((tx) => suspendUser(other, tx, asst.userId, { reason: "Changed", until: soon, removeFutureAssignments: false }))).resolves.toMatchObject({
      suspensionReason: "Changed",
    });
    const coord = (await makeUser(get().db, "coordinator", `aor-coord${seq++}@example.test`)).actor;
    await expect(f.run((tx) => suspendUser(coord, tx, coord.userId, { reason: "Own", until: soon, removeFutureAssignments: false }))).resolves.toMatchObject({
      suspensionReason: "Own",
    });
  });

  test("on their own invoice's payment issue they act as the payee and cannot move or close it", async () => {
    const asst = await assistant();
    const inv = await invoiceFor(asst, "sent");
    const issue = await f.run((tx) => reportNonPayment(asst, tx, inv.id, "Never arrived", new Date("2036-08-01T15:00:00Z")));
    await f.run((tx) => addIssueNote(asst, tx, issue.id, "Still nothing", "deputy", new Date("2036-08-02T09:00:00Z")));
    const [note] = await get().db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "issue_note")));
    expect(note.party).toBe("deputy");
    await expect(f.run((tx) => addIssueNote(asst, tx, issue.id, "Internal", "internal", new Date("2036-08-02T10:00:00Z")))).rejects.toThrow(
      "Only staff can add internal notes.",
    );
    const MOVE = "A coordinator or another assistant coordinator moves or closes the payment issue on your invoice.";
    await expect(f.run((tx) => setIssueWaitingOn(asst, tx, issue.id, "vendor", undefined, new Date("2036-08-02T15:00:00Z")))).rejects.toThrow(MOVE);
    await expect(f.run((tx) => closeIssue(asst, tx, issue.id, "resolved", "Sorted", new Date("2036-08-03T15:00:00Z")))).rejects.toThrow(MOVE);
    await expect(f.run((tx) => closeIssue(other, tx, issue.id, "resolved", "Sorted", new Date("2036-08-03T15:00:00Z")))).resolves.toMatchObject({ status: "resolved" });
  });

  test("a vendor manager made an assistant cannot approve or decline their own cancellation request", async () => {
    const deputy = await f.person();
    const manager: Actor = { ...deputy, managedVendorIds: [f.vendorId] };
    const { job } = await f.mkJob();
    const late = new Date(job.startAt.getTime() - 10 * HOUR);
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late }));
    const [req] = await get().db.select().from(jobChangeRequests).where(and(eq(jobChangeRequests.jobId, job.id), eq(jobChangeRequests.status, "pending")));
    await f.run((tx) => updateUser(f.coord, tx, deputy.userId, { role: "assistant_coordinator" }));
    const asst: Actor = { ...deputy, role: "assistant_coordinator", managedVendorIds: [] };
    await expect(f.run((tx) => approveJobChange(asst, tx, req.id, late))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => declineJobChange(asst, tx, req.id, "Keep it", late))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => declineJobChange(other, tx, req.id, "Keep it", late))).resolves.toMatchObject({ status: "declined" });
  });

  test("a vendor manager made an assistant cannot approve or decline their own change request; another assistant can", async () => {
    const { db } = get();
    const deputy = await f.person();
    const { job } = await f.mkJob();
    const [req] = await db.insert(jobChangeRequests).values({ jobId: job.id, requestedBy: deputy.userId, patch: { notes: "Bring a radio" } }).returning();
    await f.run((tx) => updateUser(f.coord, tx, deputy.userId, { role: "assistant_coordinator" }));
    const asst: Actor = { ...deputy, role: "assistant_coordinator" };
    await expect(f.run((tx) => approveJobChange(asst, tx, req.id, NOW))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => declineJobChange(asst, tx, req.id, "Keep it", NOW))).rejects.toThrow(OWN_REQUEST);
    expect((await db.select({ s: jobChangeRequests.status }).from(jobChangeRequests).where(eq(jobChangeRequests.id, req.id)))[0].s).toBe("pending");
    await expect(f.run((tx) => approveJobChange(other, tx, req.id, NOW))).resolves.toMatchObject({ notes: "Bring a radio" });
  });

  test("cannot approve or decline a vendor request they sent; another assistant can, and one with no sender stays theirs to decide", async () => {
    const { db } = get();
    const asst = await assistant();
    const requested = async (by: string | null) => {
      const { job } = await f.mkJob();
      await db.update(jobs).set({ state: "requested", requestedByUserId: by }).where(eq(jobs.id, job.id));
      return job.id;
    };
    const stateOf = async (id: string) => (await db.select({ s: jobs.state }).from(jobs).where(eq(jobs.id, id)))[0].s;
    const own = await requested(asst.userId);
    await expect(f.run((tx) => approveRequest(asst, tx, own))).rejects.toThrow(OWN_REQUEST);
    await expect(f.run((tx) => declineRequest(asst, tx, own, "Not needed"))).rejects.toThrow(OWN_REQUEST);
    expect(await stateOf(own)).toBe("requested");
    await expect(f.run((tx) => approveRequest(other, tx, own))).resolves.toMatchObject([{ state: "scheduled" }]);
    const unsent = await requested(null);
    await expect(f.run((tx) => declineRequest(asst, tx, unsent, "Not needed"))).resolves.toMatchObject([{ state: "declined" }]);
  });

  // Review Focus 2
  test("a deputy made an assistant keeps open requests, and approving them works", async () => {
    const deputy = await f.person();
    const hire = await f.run((tx) => requestHireDate(deputy, tx, { hireDate: "2016-01-01" }, NOW));
    const shift = await askShift(deputy);
    await f.run((tx) => updateUser(f.coord, tx, deputy.userId, { role: "assistant_coordinator" }));
    expect(await f.run((tx) => approveHireDateRequest(f.coord, tx, hire.id, {}, NOW))).toMatchObject({ outcome: "approved" });
    expect(await f.run((tx) => approveShiftRequest(f.coord, tx, shift.id, {}, NOW))).toMatchObject({ outcome: "approved" });
  });
});
