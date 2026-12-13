import { runnerFor, withTx } from "@/db/client";
import { getSettings } from "@/domain/settings/settings";
import { resetTrainingData } from "@/domain/training/reset";
import { isBusy } from "@/lib/db-errors";

/** How many times the nightly reset runs before it gives up until the next night. */
const RESET_ATTEMPTS = 3;

/**
 * Nightly at 3:00 AM agency time, in training mode only: puts the training data back to the starting demo data,
 * unless an admin turned it off (the live setting `trainingNightlyReset`, on by default).
 * The reset empties every table, so a practice save that holds one row and then reads a table the reset already
 * holds can deadlock with it, and the database may cancel the reset. Nobody is waiting to try again at 3:00 AM, so
 * it tries again itself.
 */
export async function trainingResetTick(now: Date): Promise<boolean> {
  const { trainingNightlyReset } = await runnerFor("live")(getSettings);
  if (!trainingNightlyReset) return false;
  for (let attempt = 1; ; attempt++) {
    try {
      await withTx((tx) => resetTrainingData("system", tx, now));
      return true;
    } catch (e) {
      if (attempt >= RESET_ATTEMPTS || !isBusy(e)) throw e;
    }
  }
}
