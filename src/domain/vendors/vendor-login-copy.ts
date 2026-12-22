/**
 * What a vendor login turned back on can do next, said after Turn on (confirm step and message). A deactivated
 * vendor's logins cannot sign in (sign-in-policy), and a login that never set a password needs a new invite.
 */
export function turnOnNote(s: { vendorActive: boolean; hasPassword: boolean }): string {
  if (!s.vendorActive) return "They cannot sign in until the vendor is reactivated.";
  if (!s.hasPassword) return "They never set a password. Send them a new invite with Resend invite.";
  return "They sign in with their password, or reset it.";
}

/** A login that has not signed in yet: whether it has set a password (by its invite or a reset), so staff know not to re-invite. */
export function notSignedInNote(hasPassword: boolean): string {
  return hasPassword ? "Password set, not signed in yet" : "Not signed in yet";
}
