import { ValidationError } from "@/domain/errors";
import { W9_UNCONFIRMED } from "@/domain/invoices/email";

/**
 * An API send that would carry the payee's W-9 is refused until the call says so with `confirmW9`, as the screens ask
 * with "Send with the W-9" (owner decision 2026-12-26). The screens' refusal names a button, so this one names the field.
 */
export async function askingForW9<T>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (e) {
    if (e instanceof ValidationError && e.message === W9_UNCONFIRMED) throw new ValidationError('This email would carry the payee\'s W-9. To send it, repeat the call with "confirmW9": true.');
    throw e;
  }
}
