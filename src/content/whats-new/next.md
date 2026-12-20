## Everyone
- **Officer safety notes stay internal.** The API no longer sends them to vendor logins. The vendor screens never showed them.

## Personnel
- **Vendor managers and their own sign-ups.** If you manage a vendor, a schedule conflict on your own sign-up is now overridden by a coordinator, an assistant coordinator or another manager of your vendor. Canceling a detail you are on, when it pays late cancellation, now sends a cancel request to a coordinator.
- **No double requests or alerts.** Clicking Request flag or Watch twice makes one request or one watch, so each alert comes once.

## Coordinators
- **Sign out everywhere is stronger.** It also clears the person's trusted devices, so their next sign-in on any device needs the emailed code.
- **Undo no-show checks the rules.** If putting the person back breaks a sign-up rule, such as an hour cap or a suspension, the rules are listed. You can continue only with an override reason, as with Assign.

## Admins
- **Changing the secrets key.** Whoever runs the server can now replace the key that protects the saved email password, API keys, map keys and calendar links. The steps are in the operations guide.
