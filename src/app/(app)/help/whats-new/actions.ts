"use server";

import { markWhatsNewSeen } from "@/domain/whats-new/seen";
import { requestContext } from "@/ui/shell/request";

/** Dismissing the update banner: this version's What's new counts as seen. Live only; training records nothing. */
export async function dismissUpdateAction(): Promise<void> {
  const ctx = await requestContext();
  if (ctx?.mode !== "live") return;
  await ctx.run((tx) => markWhatsNewSeen(ctx.actor, tx));
}
