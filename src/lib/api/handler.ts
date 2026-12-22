import { createHmac, timingSafeEqual } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import type { z } from "zod";
import { runInMode, runnerFor, type DataMode, type TxRunner } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { RateLimitedError, authenticateApiKey, type ApiKeyScope } from "@/domain/api-keys/api-keys";
import { assertCan } from "@/domain/auth/policy";
import { getRequestContext } from "@/domain/auth/session";
import { contextForSession, type RequestContext } from "@/domain/training/mode";
import { DomainError, ForbiddenError, MissingFileError, NotFoundError, RuleViolation, UnauthenticatedError, ValidationError } from "@/domain/errors";
import { sessions } from "@/db/schema";
import { and, eq, gt } from "drizzle-orm";
import type { RouteDef } from "./registry";
import { isBusy, LOCK_BUSY_MESSAGE, refusalMessage } from "@/lib/db-errors";
import { errorForLog } from "@/lib/log-error";

export type { TxRunner } from "@/db/client";

export type Principal =
  | { kind: "session"; actor: Actor; mode: DataMode; context: RequestContext }
  | { kind: "apiKey"; actor: Actor; mode: "live"; key: { id: string; name: string; prefix: string; scopes: ApiKeyScope[] } };

const live = runnerFor("live");

/**
 * The one place an API request's data source is chosen, from the mode its session had when the request started.
 * API keys always use live data, never training mode, whatever else the request carries.
 */
export function getTx(principal: Principal | null): TxRunner {
  if (!principal || principal.kind === "apiKey") return live;
  return principal.context.run;
}

function sessionPrincipal(context: RequestContext): Principal {
  return { kind: "session", actor: context.actor, mode: context.mode, context };
}

const KEY_MARKER = "ed_live_";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for an id in a route path that cannot be a record id (so the answer is 404 without a query). */
function isMalformedId(value: string): boolean {
  return !UUID.test(value);
}

/**
 * The session token from a signed `token.signature` value, as the session cookie holds it, or null when the
 * signature does not match. The token alone is refused: a script that read it from a page could replay it from
 * anywhere (audit 2026-12-21).
 */
function signedSessionToken(value: string): string | null {
  let signed: string;
  try {
    // A value copied from the cookie as stored is URL-encoded.
    signed = decodeURIComponent(value);
  } catch {
    return null;
  }
  const dot = signed.lastIndexOf(".");
  const secret = process.env.BETTER_AUTH_SECRET;
  if (dot <= 0 || !secret) return null;
  const token = signed.slice(0, dot);
  const given = Buffer.from(signed.slice(dot + 1));
  const expected = Buffer.from(createHmac("sha256", secret).update(token).digest("base64"));
  return given.length === expected.length && timingSafeEqual(given, expected) ? token : null;
}

/**
 * Who is calling: an API key (`Authorization: Bearer ed_live_...`), a signed session token sent as a bearer token
 * (the native app), or the session cookie. Null when there is none. A key that is not valid is an error, not anonymous.
 */
async function authenticate(req: Request, path: string): Promise<Principal | null> {
  const header = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (m) {
    const token = m[1];
    if (token.startsWith(KEY_MARKER)) {
      const { key, actor } = await live((tx) => authenticateApiKey(tx, token, { method: req.method, path }));
      return { kind: "apiKey", actor, mode: "live", key };
    }
    const raw = signedSessionToken(token);
    const s = !raw
      ? null
      : await live(async (tx) => {
          const [row] = await tx.select({ id: sessions.id, userId: sessions.userId }).from(sessions).where(and(eq(sessions.token, raw), gt(sessions.expiresAt, new Date())));
          return row ?? null;
        });
    const context = s ? await contextForSession(s) : null;
    if (!context) throw new UnauthenticatedError("The session has ended. Sign in again.");
    return sessionPrincipal(context);
  }
  const context = await getRequestContext(req.headers);
  return context ? sessionPrincipal(context) : null;
}

const STATUS: Record<string, number> = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  validation: 400,
  rule_violation: 409,
  too_large: 413,
};

/** A database refusal the caller caused, as a domain error; anything else is left alone (a 500). */
function fromDatabase(e: unknown): DomainError | null {
  // A save that waited too long on a row someone else is saving (lock timeout), or a deadlock: try again.
  if (isBusy(e)) return new RuleViolation([{ check: "db.busy", ok: false, message: LOCK_BUSY_MESSAGE }], LOCK_BUSY_MESSAGE);
  const refused = refusalMessage(e);
  return refused ? new ValidationError(refused) : null;
}

function json(status: number, body: unknown, headers: HeadersInit = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

/**
 * The response for a thrown error: domain errors map to their status (RuleViolation is 409 with its checks),
 * database refusals to 400 (a busy row or a deadlock to 409), a rate-limited key to 429. With `hideForbidden` (files and records named by id) a forbidden read answers
 * 404 so ids cannot be probed. Anything else is logged here without the query's values (Next would log the whole
 * error) and answered with a plain 500; Next's own control-flow errors are rethrown.
 */
export function errorResponse(e: unknown, opts: { hideForbidden?: boolean; route?: string } = {}): Response {
  if (e instanceof RateLimitedError) return json(429, { error: { code: "rate_limited", message: e.message } }, { "retry-after": "60" });
  const err = e instanceof DomainError ? e : fromDatabase(e);
  if (!err) {
    unstable_rethrow(e);
    console.error(`${opts.route ?? "An API request"} failed:`, errorForLog(e));
    return json(500, { error: { code: "internal", message: "Something went wrong. Try again." } });
  }
  let status = STATUS[err.code] ?? 400;
  if (status === 403 && opts.hideForbidden && !(err instanceof KeyScopeError)) status = 404;
  // Where a forbidden read is hidden, every 404 says the same words, so the message cannot tell the two apart either.
  // A file missing from storage keeps its words: it is found only after the access check.
  if (status === 404) return json(404, { error: { code: "not_found", message: err instanceof NotFoundError && (!opts.hideForbidden || err instanceof MissingFileError) ? err.message : "Not found." } });
  const body: { code: string; message: string; checks?: unknown; fields?: unknown } = { code: err.code, message: err.message };
  if (err instanceof RuleViolation) {
    body.checks = err.checks;
    if (err.fields) body.fields = err.fields;
  }
  return json(status, { error: body }, status === 401 ? { "www-authenticate": "Bearer" } : {});
}

function issueMessage(error: z.ZodError): string {
  const i = error.issues[0];
  const where = i.path.length > 0 ? `${i.path.join(".")}: ` : "";
  return `${where}${i.message}`;
}

function parse<T>(schema: z.ZodType<T> | undefined, raw: unknown): T {
  if (!schema) return undefined as T;
  const r = schema.safeParse(raw);
  if (!r.success) throw new ValidationError(issueMessage(r.error));
  return r.data;
}

type Out<S> = S extends z.ZodType ? z.output<S> : undefined;

export type HandlerContext<D extends RouteDef> = {
  req: Request;
  params: Record<string, string>;
  body: Out<D["body"]>;
  query: Out<D["query"]>;
  /** Null on public routes, which never read the caller. */
  actor: D extends { public: true } ? null : Actor;
  principal: D extends { public: true } ? null : Principal;
  /** Runs work in one transaction on this request's data source (see getTx). */
  run: TxRunner;
};

type RouteContext = { params: Promise<Record<string, string>> };

/** Which key scopes a route needs: reads (GET, or a read-only POST) need read or write, changes need write, W-9 files add w9. */
function requiredScopes(def: RouteDef): ApiKeyScope[] {
  const base: ApiKeyScope[] = def.method === "GET" || def.readOnly ? [] : ["write"];
  return def.w9 ? [...base, "w9"] : base;
}

/** A key without the scope a route needs. Always 403, even where other refusals read as not found. */
class KeyScopeError extends ForbiddenError {}

/** For a route that reads a W-9 only on request: an API key also needs this scope then. Always 403 when it is missing. */
export function requireKeyScope(p: Principal, scope: ApiKeyScope): void {
  if (p.kind === "apiKey" && !p.key.scopes.includes(scope)) throw new KeyScopeError(`This API key does not have the ${scope} scope.`);
}

function checkScopes(def: RouteDef, p: Principal): void {
  if (p.kind !== "apiKey") return;
  const has = new Set(p.key.scopes);
  if (!has.has("read") && !has.has("write")) throw new KeyScopeError("This API key has no read scope.");
  const missing = requiredScopes(def).filter((s) => !has.has(s));
  if (missing.length) throw new KeyScopeError(`This API key does not have the ${missing.join(" and ")} scope.`);
}

/**
 * A malformed id in the path is answered as not found, before any read. A detail number passes where the route takes
 * one, and so does an invoice number (any prefix the settings accept), which the route reads itself.
 */
function assertWellFormedIds(params: Record<string, string>, def: Pick<RouteDef, "detailNumber" | "invoiceNumber">): void {
  for (const [name, value] of Object.entries(params)) {
    if (def.detailNumber && name === "id" && /^\d{1,9}$/.test(value)) continue;
    if (def.invoiceNumber && name === "id") continue;
    if ((name === "id" || name.endsWith("Id")) && isMalformedId(value)) throw new NotFoundError();
  }
}

/** Whether the request was signed in by the browser's session cookie (no bearer token), not a token or key. */
function viaCookie(req: Request, principal: Principal | null): boolean {
  return principal?.kind === "session" && !/^Bearer\s+\S+$/i.test((req.headers.get("authorization") ?? "").trim());
}

/**
 * Whether a cookie-signed write came from the app's own pages. A page on a sibling host is the same site, so the
 * SameSite=Lax cookie goes with its text/plain POST, which needs no preflight (security scan 2026-12-02). The
 * browser's Sec-Fetch-Site decides when sent; else the Origin must be the host the request was sent to, or the
 * app's public address. No origin at all is refused: a browser always sends one with a write.
 */
function fromOwnPage(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return false;
  try {
    const from = new URL(origin);
    if (from.host === (req.headers.get("host") ?? new URL(req.url).host)) return true;
    const base = process.env.APP_URL ?? process.env.BETTER_AUTH_URL;
    return !!base && from.origin === new URL(base).origin;
  } catch {
    return false;
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const NOT_FROM_APP = "This request did not come from the app. Open the app and try again.";

/**
 * A cookie-signed write from another site is refused (403); one whose JSON body does not say so answers 415. So is a
 * cookie-signed GET that writes (`ownPages`, an audited export) when the browser says another site's link or page
 * started it. A browser that sends no Sec-Fetch-Site is let through there, as a GET carries no Origin to check.
 */
function refuseCrossSiteWrite(req: Request, def: RouteDef, principal: Principal | null): Response | null {
  if (!viaCookie(req, principal)) return null;
  if (SAFE_METHODS.has(req.method)) {
    const site = req.headers.get("sec-fetch-site");
    if (def.ownPages && (site === "cross-site" || site === "same-site")) throw new ForbiddenError(NOT_FROM_APP);
    return null;
  }
  if (!fromOwnPage(req)) throw new ForbiddenError(NOT_FROM_APP);
  if (def.body && !/^application\/json\s*(;|$)/i.test(req.headers.get("content-type") ?? "")) {
    return json(415, { error: { code: "unsupported_media_type", message: "Send the details as JSON." } });
  }
  return null;
}

/** The request body as JSON; an empty body is undefined. */
async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  try {
    return text === "" ? undefined : JSON.parse(text);
  } catch {
    throw new ValidationError("Send the details as JSON.");
  }
}

/**
 * The one handler every /api/v1 route uses. It authenticates (session cookie, a session token as a bearer token,
 * or an API key), checks the key's scopes, refuses a cookie-signed write from another site, answers 404 for a malformed id in the path, validates the JSON body and
 * query with the route's Zod schemas, runs `fn` and maps errors (see errorResponse). `fn` returns the `data` of a
 * JSON answer, or a Response of its own (files). The schemas also build the OpenAPI document.
 */
export function apiHandler<D extends RouteDef>(def: D, fn: (ctx: HandlerContext<D>) => Promise<unknown>): (req: Request, ctx: RouteContext) => Promise<Response> {
  return async (req, routeCtx) => {
    try {
      const params = (await routeCtx?.params) ?? {};
      // Public routes need no one (and read no session), so a stale cookie or token never blocks them.
      const principal = def.public ? null : await authenticate(req, new URL(req.url).pathname);
      if (!principal && !def.public) throw new UnauthenticatedError();
      if (principal) checkScopes(def, principal);
      if (principal && def.can) assertCan(principal.actor, def.can);
      const refused = refuseCrossSiteWrite(req, def, principal);
      if (refused) return refused;
      assertWellFormedIds(params, def);
      const query = parse(def.query, Object.fromEntries(new URL(req.url).searchParams));
      const body = def.body ? parse(def.body, await readJson(req)) : undefined;
      const ctx = { req, params, body, query, actor: principal?.actor ?? null, principal, run: getTx(principal) } as HandlerContext<D>;
      // The whole handler runs in the request's mode, so storage, PDFs and email outside `run` follow it too.
      const mode: DataMode = principal?.kind === "session" ? principal.mode : "live";
      const out = await runInMode(mode, () => fn(ctx));
      if (out instanceof Response) return out;
      return json(def.status ?? 200, { data: out ?? null });
    } catch (e) {
      return errorResponse(e, { hideForbidden: def.hideForbidden, route: `${def.method} ${def.path}` });
    }
  };
}
