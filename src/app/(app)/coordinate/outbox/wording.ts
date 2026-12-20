/** Where the Outbox is open: training mode, the staging site, or the live site while outgoing email is paused. */
export type OutboxSite = "training" | "staging" | "paused";

/** The Outbox page's lines: what it holds there and who can open it (training: coordinators and admins; otherwise admins). */
export function outboxWording(site: OutboxSite, pageSize: number): { sub: string; empty: string } {
  const shown = `Nothing here was sent to anyone. The newest ${pageSize} are shown.`;
  const kept = "Invoices, alerts and other email show up here instead of being sent.";
  if (site === "training") return { sub: `Email the app would have sent in training. ${shown} Coordinators and admins can open it.`, empty: kept };
  if (site === "staging") {
    return { sub: `Email the app would have sent on this site. ${shown} Only admins can open it, because it holds sign-in codes, reset links and invites.`, empty: kept };
  }
  return {
    sub: `Email the app kept while outgoing email was paused. ${shown} Only admins can open it.`,
    empty: "Alerts and other email kept while outgoing email is paused show up here. Invoices are never kept: each one fails with the reason and can be sent again.",
  };
}
