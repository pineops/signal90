import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db/client";
import { users } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import type { UserListRow } from "../admin/views";
import type { AddressStatus, SignInStatus, W9Status } from "./account-status";

/**
 * The Users list's filters, sort and page, kept in the address bar so a view can be shared, and remembered per
 * person on request ("Remember my filters"), like the Details filters.
 */

export const SORTS = ["name", "role", "rank", "address", "w9", "signIn", "lastSignIn"] as const;
export type UserSort = (typeof SORTS)[number];
export const PAGE_SIZE = 50;

const ROLES = ["personnel", "assistant_coordinator", "coordinator", "admin"] as const;
const ADDRESS: readonly AddressStatus[] = ["on_file", "incomplete", "missing"];
const W9: readonly W9Status[] = ["current", "pending", "expiring", "expired", "missing"];
const SIGN_IN: readonly SignInStatus[] = ["invited", "active", "locked"];

export type UserListFilters = {
  role: (typeof ROLES)[number] | "";
  /** A rank id, "none" for no rank, or "" for any. */
  rank: string;
  /** A special flag id, with whether the person has it or lacks it. */
  flag: string;
  flagMode: "has" | "lacks";
  address: AddressStatus | "";
  w9: W9Status | "";
  signIn: SignInStatus | "";
  sort: UserSort;
  dir: "asc" | "desc";
};

export const NO_USER_FILTERS: UserListFilters = { role: "", rank: "", flag: "", flagMode: "has", address: "", w9: "", signIn: "", sort: "name", dir: "asc" };

const ID = /^[\w-]{1,64}$/;
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T | "" => (typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : "");
const id = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : "");
const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** From the address bar (or a saved set); anything unknown is dropped. */
export function parseUserFilters(raw: Record<string, unknown>): UserListFilters {
  const get = (k: string) => first(raw[k]);
  return {
    role: pick(get("role"), ROLES),
    rank: id(get("rank")),
    flag: id(get("flag")),
    flagMode: get("flagMode") === "lacks" ? "lacks" : "has",
    address: pick(get("address"), ADDRESS),
    w9: pick(get("w9"), W9),
    signIn: pick(get("signIn"), SIGN_IN),
    sort: pick(get("sort"), SORTS) || "name",
    dir: get("dir") === "desc" ? "desc" : "asc",
  };
}

/** The filters with any W-9 filter or W-9 sort dropped, for an agency that does not use W-9s. */
export function withoutW9(f: UserListFilters): UserListFilters {
  return f.sort === "w9" ? { ...f, w9: "", sort: "name", dir: "asc" } : { ...f, w9: "" };
}

/** The filters as address-bar parameters, leaving out defaults. */
export function userFilterParams(f: UserListFilters): URLSearchParams {
  const q = new URLSearchParams();
  for (const k of ["role", "rank", "flag", "address", "w9", "signIn"] as const) if (f[k]) q.set(k, f[k]);
  if (f.flag && f.flagMode === "lacks") q.set("flagMode", "lacks");
  if (f.sort !== "name") q.set("sort", f.sort);
  if (f.dir === "desc") q.set("dir", "desc");
  return q;
}

/** How many filters are on (sort does not count). */
export function activeUserFilters(f: UserListFilters): number {
  return (["role", "rank", "flag", "address", "w9", "signIn"] as const).filter((k) => f[k]).length;
}

function matches(u: UserListRow, f: UserListFilters): boolean {
  if (f.role && u.role !== f.role) return false;
  if (f.rank === "none" ? u.rankId !== null : f.rank && u.rankId !== f.rank) return false;
  if (f.flag && u.flags.some((x) => x.id === f.flag) !== (f.flagMode === "has")) return false;
  if (f.address && u.address !== f.address) return false;
  if (f.w9 && u.w9 !== f.w9) return false;
  return !(f.signIn && u.signIn !== f.signIn);
}

const ORDER: Record<string, number> = Object.fromEntries([...ROLES, ...ADDRESS, ...W9, ...SIGN_IN].map((k, i) => [k, i]));
const KEY: Record<UserSort, (u: UserListRow) => string | number> = {
  name: (u) => u.name.toLowerCase(),
  role: (u) => ORDER[u.role] ?? 99,
  rank: (u) => u.rankOrder ?? Number.MAX_SAFE_INTEGER,
  address: (u) => ORDER[u.address],
  w9: (u) => ORDER[u.w9],
  signIn: (u) => ORDER[u.signIn],
  lastSignIn: (u) => u.lastSignInAt?.getTime() ?? 0,
};

/** The rows the filters keep, sorted (ties by name), and the page of them to show (1-based). */
export function applyUserFilters(rows: UserListRow[], f: UserListFilters, page: number): { matching: UserListRow[]; shown: UserListRow[]; pages: number; page: number } {
  const key = KEY[f.sort];
  const sign = f.dir === "desc" ? -1 : 1;
  const matching = rows
    .filter((u) => matches(u, f))
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (ka < kb) return -sign;
      if (ka > kb) return sign;
      return a.name.localeCompare(b.name);
    });
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { matching, shown: matching.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE), pages, page: p };
}

const saved = z.object({ role: z.string(), rank: z.string(), flag: z.string(), flagMode: z.string(), address: z.string(), w9: z.string(), signIn: z.string(), sort: z.string(), dir: z.string() }).partial();

/** The person's remembered filters, or null. */
export async function savedUserFilters(actor: Actor, tx: Tx): Promise<UserListFilters | null> {
  assertCan(actor, "user.manage");
  const [row] = await tx.select({ v: users.userListFilters }).from(users).where(eq(users.id, actor.userId));
  const parsed = saved.safeParse(row?.v);
  return row?.v && parsed.success ? parseUserFilters(parsed.data) : null;
}

/** Remembers these filters for the person alone, or forgets them (null). Audited like the Details filters. */
export async function saveUserFilters(actor: Actor, tx: Tx, filters: UserListFilters | null): Promise<void> {
  assertCan(actor, "user.manage");
  const before = await savedUserFilters(actor, tx);
  const after = filters ? parseUserFilters(filters) : null;
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await tx.update(users).set({ userListFilters: after }).where(eq(users.id, actor.userId));
  await recordAudit(tx, { actor, action: "user.user_list_filters", entityType: "user", entityId: actor.userId, before, after });
}
