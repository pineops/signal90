/** What attaching a W-9 to an invoice email means, in one place so every screen says the same. */
export const W9_EMAIL_RISK =
  "That emails their tax information, including their Social Security or tax ID number. Once sent, the copy in the vendor's mailbox is outside Signal 90's encryption and cannot be recalled or deleted from here.";

export const W9_EMAIL_RISK_OWN =
  "That emails your tax information, including your Social Security or tax ID number. Once sent, the copy in the vendor's mailbox is outside Signal 90's encryption and cannot be recalled.";

export const W9_MODE_UPLOADED_WARNING = `Invoices can carry a deputy's W-9 by email. ${W9_EMAIL_RISK} Kept outside Signal 90 never emails a W-9.`;

/** The warning under "Attach my W-9" on the billing form: the deputy's own, or on behalf of someone. */
export function w9BillWarning(onBehalf: boolean): string {
  return onBehalf ? `Their W-9 goes to the vendor by email with this invoice. ${W9_EMAIL_RISK}` : `Your W-9 goes to the vendor by email with this invoice. ${W9_EMAIL_RISK_OWN}`;
}
