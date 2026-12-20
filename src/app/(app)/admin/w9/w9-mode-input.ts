import type { W9Mode } from "@/domain/w9/in-use";

/**
 * What a W-9 choice sends. Kept outside Signal 90 needs the address, so it sends the box as typed. Off and Uploaded in
 * Signal 90 send the mode only: whatever is half typed never blocks them, and the stored address stays as it is.
 */
export function w9ModeInput(mode: W9Mode, typed: string): { mode: W9Mode; email?: string } {
  return mode === "outside" ? { mode, email: typed } : { mode };
}
