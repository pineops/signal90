import { sql } from "drizzle-orm";
import { dbFor, trainingConfigured, type DataMode } from "@/db/client";
import { appEnvFromProcess } from "@/lib/env";
import { isAgencyStaff } from "@/domain/auth/roles";
import { getRequestContext } from "@/domain/auth/session";

export const dynamic = "force-dynamic";

const TIMEOUT_MS = 3000;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS).unref())]);
}

type Check = "ok" | "down";

async function check(mode: DataMode): Promise<{ database: Check; queue: Check }> {
  const db = dbFor(mode);
  try {
    await withTimeout(db.execute(sql`select 1`));
  } catch {
    return { database: "down", queue: "down" };
  }
  try {
    // The queue is pg-boss in the same database; installed by the release step.
    await withTimeout(db.execute(sql`select version from pgboss.version`));
    return { database: "ok", queue: "ok" };
  } catch {
    return { database: "ok", queue: "down" };
  }
}

/** The training database: off when there is none, else whether it answers. */
async function trainingStatus(): Promise<"ok" | "down" | "off"> {
  if (!trainingConfigured()) return "off";
  return (await check("training")).database === "ok" ? "ok" : "down";
}

/** Whether the request comes from a signed-in coordinator or admin (their real role, in training mode too). */
async function staff(req: Request): Promise<boolean> {
  if (!req.headers.get("cookie")) return false;
  try {
    const ctx = await withTimeout(getRequestContext(req.headers));
    return ctx !== null && isAgencyStaff(ctx.user.role);
  } catch {
    return false;
  }
}

/**
 * For the container health check and uptime monitors: 200 when the live database and the queue answer, 503
 * otherwise. Public, and it never shows error details. Signed out it shows only that; a staging site also says it is
 * staging, so screenshot tools can tell demo data from a live site. A signed-in coordinator or admin also sees the app
 * mode and the training database, which is reported but never fails the check (owner decision 2026-12-21).
 */
export async function GET(req: Request): Promise<Response> {
  const live = await check("live");
  const ok = live.database === "ok" && live.queue === "ok";
  const appEnv = appEnvFromProcess();
  const details = ok && (await staff(req)) ? { appEnv, ...live, training: await trainingStatus() } : { ...(appEnv === "staging" ? { appEnv } : {}), ...live };
  return Response.json(
    { status: ok ? "ok" : "unavailable", ...details },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
