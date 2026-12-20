"use server";

import { addOppositeTeam, removeShiftTeam, removeShiftTime, saveShiftTeam, saveShiftTime, setUserShift, type ShiftChoice } from "@/domain/shifts/manage";
import { assertCan } from "@/domain/auth/policy";
import { shiftClashes, type ShiftClash } from "@/domain/shifts/clashes";
import type { ActionResult } from "../../_personnel/result";
import { agencyAct } from "../_admin/session";

export async function saveShiftTeamAction(input: { id?: string; name: string; cycle: string; anchorDate: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await saveShiftTeam(actor, tx, input);
    return { ok: true, message: input.id ? "Team saved." : "Team added." };
  });
}

/** Adds the team that works this one's days off, named as the coordinator typed it. */
export async function addOppositeTeamAction(input: { name: string; cycle: string; anchorDate: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await addOppositeTeam(actor, tx, input);
    return { ok: true, message: "Opposite team added." };
  });
}

export async function removeShiftTeamAction(id: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await removeShiftTeam(actor, tx, id);
    return { ok: true, message: "Team removed." };
  });
}

export async function saveShiftTimeAction(input: { id?: string; label: string; startTime: string; endTime: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await saveShiftTime(actor, tx, input);
    return { ok: true, message: input.id ? "Shift time saved." : "Shift time added." };
  });
}

export async function removeShiftTimeAction(id: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await removeShiftTime(actor, tx, id);
    return { ok: true, message: "Shift time removed." };
  });
}

export async function setUserShiftAction(input: { userId: string } & ShiftChoice): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await setUserShift(actor, tx, input.userId, { shiftTeamId: input.shiftTeamId, shiftTimeId: input.shiftTimeId });
    return { ok: true, message: "Shift saved." };
  });
}

/** The sign-ups a new team and shift time would block for the person, for the confirm step. None for No shift. */
export async function shiftClashesAction(input: { userId: string } & ShiftChoice): Promise<ShiftClash[]> {
  if (!input.shiftTeamId || !input.shiftTimeId) return [];
  const choice = { shiftTeamId: input.shiftTeamId, shiftTimeId: input.shiftTimeId };
  let clashes: ShiftClash[] = [];
  const r = await agencyAct(async (actor, tx) => {
    assertCan(actor, "shiftTeams.manage");
    clashes = await shiftClashes(tx, input.userId, choice, new Date());
  });
  return r.ok ? clashes : [];
}
