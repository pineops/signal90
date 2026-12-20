/**
 * Notes for deputies after the vendor changes on the new detail form: blank notes, or notes still holding the last
 * vendor's notes, take the new vendor's notes; anything the coordinator typed stays.
 */
export function notesAfterVendorChange(current: string, previousVendorNotes: string | null, nextVendorNotes: string | null): string {
  const untouched = current.trim() === "" || current === (previousVendorNotes ?? "");
  return untouched ? (nextVendorNotes ?? "") : current;
}
