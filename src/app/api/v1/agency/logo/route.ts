import { MAX_LOGO_BYTES, readAgencyLogo, setAgencyLogo } from "@/domain/settings/logo";
import { getRequestContext } from "@/domain/auth/session";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { UPLOAD_ENVELOPE, limitedFormData } from "../../files";

export const dynamic = "force-dynamic";


/**
 * The agency logo, public so sign-in and printed pages can show it. Serves only the file the settings name as
 * the logo (always a PNG), never any other stored file. The route reads no session for access, but a viewer
 * practicing in training gets training's own logo (owner, 2026-12-05), never cached: the same browser can switch
 * back to live with the same cookie, and a kept copy would then show the practice logo there. Pages ask for the logo as
 * `?v=<file id>` and each upload is a new file, so that address is kept for a year; any other address keeps 5 minutes,
 * since it may name an older upload and still get today's logo.
 */
export const GET = apiHandler(routes["GET /agency/logo"], async ({ req, run }) => {
  const context = await getRequestContext(req.headers).catch(() => null);
  const practicing = context?.mode === "training";
  const logo = await (practicing ? context.run : run)((tx) => readAgencyLogo(tx));
  if (!logo) throw new NotFoundError("No logo is set.");
  return new Response(new Uint8Array(logo.body), {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": cacheFor(practicing, new URL(req.url).searchParams.get("v") === logo.id),
      "X-Content-Type-Options": "nosniff",
      ETag: `"${logo.id}"`,
    },
  });
});

function cacheFor(practicing: boolean, current: boolean): string {
  if (practicing) return "private, no-store";
  return current ? "public, max-age=31536000, immutable" : "public, max-age=300";
}

/**
 * Coordinators and admins upload a new logo as multipart form data (field `logo`). A route rather than a server
 * action, so server actions keep Next's default 1 MB body limit while a logo may be up to 20 MB.
 */
export const POST = apiHandler(routes["POST /agency/logo"], async ({ actor, req, run }) => {
  const form = await limitedFormData(req, MAX_LOGO_BYTES + UPLOAD_ENVELOPE, "The logo can be at most 20 MB.");
  const file = form?.get("logo");
  if (!(file instanceof File) || file.size === 0) throw new ValidationError("Choose a PNG, SVG, JPG or WebP file.");
  const body = Buffer.from(await file.arrayBuffer());
  await run((tx) => setAgencyLogo(actor, tx, { filename: file.name, body }));
  return { message: "Logo saved. Invoices use it from now on." };
});
