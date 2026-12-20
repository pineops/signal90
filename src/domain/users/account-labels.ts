/** The Users list status values and their words, with no imports, so client components can use them. */

export type AddressStatus = "on_file" | "incomplete" | "missing";
export type W9Status = "current" | "pending" | "expiring" | "expired" | "missing";
export type SignInStatus = "invited" | "active" | "locked";

export const ADDRESS_STATUS_LABEL: Record<AddressStatus, string> = { on_file: "On file", incomplete: "Incomplete", missing: "Missing" };
export const W9_STATUS_LABEL: Record<W9Status, string> = { current: "Current", pending: "Pending review", expiring: "Expiring", expired: "Expired", missing: "Missing" };
export const SIGN_IN_STATUS_LABEL: Record<SignInStatus, string> = { invited: "Invited", active: "Active", locked: "Locked out" };
