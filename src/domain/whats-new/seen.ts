import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { users } from "@/db/schema";
import type { Actor, Role } from "@/domain/actor";
import type { AgencySettings } from "@/domain/settings/settings";
import type { DataMode } from "@/domain/training/mode";
import { APP_VERSION, compareVersions } from "./notes";

/**
 * Who sees the update banner and What's new, and which updates are new to them (owner decisions 2026-12-02).
 * Coordinators, admins and assistant coordinators always; deputies while the agency switch is on; vendors never; nobody
 * in training.
 */
export function canSeeWhatsNew(role: Role, settings: AgencySettings, mode: DataMode): boolean {
  if (role === "vendor" || mode !== "live") return false;
  if (role === "personnel") return settings.deputiesSeeWhatsNew;
  return true;
}

/** The newest version whose What's new this person has seen; null when none is recorded. */
export async function whatsNewSeen(actor: Actor, tx: Tx): Promise<string | null> {
  const [row] = await tx.select({ seen: users.whatsNewSeen }).from(users).where(eq(users.id, actor.userId));
  return row?.seen ?? null;
}

/** The banner shows while this version is newer than the one seen. Never in training, never with nothing recorded. */
export function showUpdateBanner(seen: string | null, mode: DataMode): boolean {
  return mode === "live" && seen !== null && compareVersions(APP_VERSION, seen) > 0;
}

/** Whether this person gets the update bar now: allowed to see What's new, and this version is new to them. */
export function showsUpdateBar(role: Role, settings: AgencySettings, seen: string | null, mode: DataMode): boolean {
  return canSeeWhatsNew(role, settings, mode) && showUpdateBanner(seen, mode);
}

/** An update the person has not seen yet. */
export function isNewSince(version: string, seen: string | null): boolean {
  return seen !== null && compareVersions(version, seen) > 0;
}

/** Records that the person has seen this version's What's new. A newer recorded version is kept. */
export async function markWhatsNewSeen(actor: Actor, tx: Tx): Promise<void> {
  const seen = await whatsNewSeen(actor, tx);
  if (seen !== null && compareVersions(seen, APP_VERSION) >= 0) return;
  await tx.update(users).set({ whatsNewSeen: APP_VERSION }).where(eq(users.id, actor.userId));
}
