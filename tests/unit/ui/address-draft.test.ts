import { describe, expect, test } from "vitest";
import { addressValue, draftAfterStoredChange, isAddressEdit } from "@/ui/components/address-value";

const A = "1 Old Rd, Pine Harbor, FL 32401";
const B = "2 New Rd, Pine Harbor, FL 32401";
const C = "3 Other Rd, Pine Harbor, FL 32401";

/** Profile, Contact: what the address box holds when the stored address changes (review of PR 35). */
describe("the address draft after the stored address changes", () => {
  test("an untouched box follows a change made by staff", () => {
    expect(draftAfterStoredChange({ draft: addressValue(A), editedSinceSubmit: false }, B).address).toBe(B);
  });

  test("submitted B with no edit since: the box shows the saved B", () => {
    expect(draftAfterStoredChange({ draft: addressValue(B), editedSinceSubmit: false }, B).address).toBe(B);
  });

  test("submitted B, then typed C while the save ran: C is kept", () => {
    expect(draftAfterStoredChange({ draft: addressValue(C), editedSinceSubmit: true }, B).address).toBe(C);
  });

  test("submitted B, then typed back to the old A while the save ran: A is kept", () => {
    expect(draftAfterStoredChange({ draft: addressValue(A), editedSinceSubmit: true }, B).address).toBe(A);
  });

  test("a lookup starting or finishing is not an edit; changed text, even back to the old address, is", () => {
    const box = addressValue(B);
    expect(isAddressEdit(box, { ...box, state: "checking" })).toBe(false);
    expect(isAddressEdit(box, { ...box, state: "verified", lat: 30.1, lng: -85.6, pin: "auto" })).toBe(false);
    expect(isAddressEdit(box, { ...box, address: A })).toBe(true);
  });
});
