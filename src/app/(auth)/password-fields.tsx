"use client";

import { useEffect, useRef } from "react";
import { FormField, Input } from "@/ui/components/FormField";

/** New password and its confirmation, as set by an invite or a reset. */
export function PasswordFields({ minLength, label = "Password", confirmError }: Readonly<{ minLength: number; label?: string; confirmError?: string }>) {
  return (
    <>
      <FormField label={label} hint={`At least ${minLength} characters.`}>
        <Input id="password" name="password" type="password" autoComplete="new-password" minLength={minLength} size="lg" required />
      </FormField>
      <FormField label={`Confirm ${label.toLowerCase()}`} error={confirmError}>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" minLength={minLength} size="lg" required />
      </FormField>
    </>
  );
}

/** The success message, read out from the form's live region, which stays on the page through the swap. */
export const PASSWORD_SET = "Your password is set.";

/** Shown in place of the form once a password is set; its heading takes focus (WCAG 4.1.3). */
export function PasswordSet() {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="flex flex-col gap-2">
      <h2 ref={heading} tabIndex={-1} className="m-0 text-title font-semibold outline-none">
        Password set
      </h2>
      <p className="m-0">
        <a href="/sign-in">Sign in</a> with your new password and the 6-digit code we email you.
      </p>
    </div>
  );
}
