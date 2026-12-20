import { cancelOrRequest, vendorCancelJob } from "@/domain/vendor-portal/requests";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

/**
 * Body: `reason`, optional `cause` and `applyLateCancelPay` (on a detail locked by a payment hold placed before the
 * late window, pay signed-up people anyway). `cause` "vendor" records the vendor's own cancellation (coordinators and
 * admins); "vendor_hold" is read from the detail's lock, never from the body. Late cancellation pay is decided by the
 * server from who cancels and when. A deputy who manages the vendor, inside the vendor cutoff, gets the pending
 * cancellation request back instead of the detail.
 */
export const POST = apiHandler(routes["POST /jobs/{id}/cancel"], async ({ actor, params, body, run }) =>
  run((tx) =>
    body.cause === "vendor"
      ? vendorCancelJob(actor, tx, params.id, body.reason, new Date(), { applyLateCancelPay: body.applyLateCancelPay })
      : cancelOrRequest(actor, tx, params.id, body.reason, { applyLateCancelPay: body.applyLateCancelPay }).then((r) => ("requested" in r ? r.requested : r.canceled)),
  ),
);
