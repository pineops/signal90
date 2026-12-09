"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import { Button } from "@/ui/components/Button";
import { FormMessage, type Message } from "../form-message";
import { PASSWORD_SET, PasswordFields, PasswordSet } from "../password-fields";
import { postAuth } from "../post-json";
import { formText } from "@/lib/form-text";

type Props = { token: string; minLength: number };

export function ResetPasswordForm({ token, minLength }: Readonly<Props>) {
  const [message, setMessage] = useState<Message>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const error = (text: string) => setMessage({ text, tone: "danger" });
  // Mismatched passwords: the error sits on Confirm, which takes focus, each time it happens (WCAG 3.3.1).
  const [mismatches, setMismatches] = useState(0);
  const [mismatch, setMismatch] = useState(false);
  useEffect(() => {
    if (mismatches) document.getElementById("confirm")?.focus();
  }, [mismatches]);

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const newPassword = formText(form, "password");
    if (newPassword !== formText(form, "confirm")) {
      // Also in the live region: submitted with Enter from Confirm, focus is already there and moving it says nothing.
      error("The passwords do not match.");
      setMismatch(true);
      setMismatches((n) => n + 1);
      return;
    }
    setMismatch(false);
    setBusy(true);
    try {
      const { status, data } = await postAuth("/reset-password", { newPassword, token });
      if (status === 200) {
        setDone(true);
        setMessage({ text: PASSWORD_SET, tone: "success" });
      } else if (data.code === "PASSWORD_TOO_SHORT") {
        error(`Use at least ${minLength} characters.`);
      } else {
        error("This reset link is not valid or has expired. Request a new link.");
      }
    } catch {
      error("The request failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  // The live region stays mounted when the form gives way to the result, so the result is read out.
  return (
    <div className="flex flex-col gap-4">
      {done ? (
        <PasswordSet />
      ) : (
        <form method="post" onSubmit={onSubmit} onChange={() => setMismatch(false)} className="flex flex-col gap-4">
          <PasswordFields confirmError={mismatch ? "The passwords do not match." : undefined} minLength={minLength} label="New password" />
          <Button type="submit" size="lg" full busy={busy}>
            Set password
          </Button>
        </form>
      )}
      <FormMessage message={message} />
    </div>
  );
}
