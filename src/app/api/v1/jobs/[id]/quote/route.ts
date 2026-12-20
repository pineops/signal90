import { buildQuote } from "@/domain/invoices/quote";
import { apiHandler, requireKeyScope } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { renderQuotePdf } from "@/lib/pdf/quote-pdf";
import { attachment } from "../../../files";

/**
 * The quote for a detail before it happens: coordinators and admins (owner decision 2026-12-03). With `w9=1` each
 * deputy's W-9 follows their page. Downloaded from Print quote on Manage this detail.
 */
export const GET = apiHandler(routes["GET /jobs/{id}/quote"], async ({ actor, principal, params, query, run }) => {
  const includeW9s = query.w9 === "1";
  if (includeW9s) requireKeyScope(principal, "w9");
  const data = await run((tx) => buildQuote(actor, tx, params.id, { includeW9s }));
  return attachment(await renderQuotePdf(data), "application/pdf", `Quote - Detail ${data.deputies[0].page.job.number}.pdf`);
});
