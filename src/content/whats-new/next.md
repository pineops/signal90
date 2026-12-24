## Everyone
- **A clearer map.** Each detail is now a dot, and details close together show as one number. Choose a number or zoom in and it breaks up. Details at the same place are listed under the map. Enter and Space now choose what is focused on the map.

## Personnel
- **New password, new calendar link.** Setting a new password with a reset link ends your calendar link. Make a new one under Calendar link on Profile, and replace the old one in your phone calendar.

## Coordinators
- **Resending an invoice with a W-9 asks first.** Resend invoice now asks you to choose Send with the W-9 before a W-9 goes out again, as a first send does.
- **Shorter agency address button.** Under Management, Users, it now says "Set all personnel except admins to the agency address". It changes the same people as before.

## Admins
- **A password reset revokes your API keys.** When an admin sets a new password with a reset link, every API key that admin made stops working at once, and the audit log shows each one with the reason "Password reset". Make new keys for any system that still needs one. This stops someone who got into an admin's email from leaving the old keys running.
- **Restore and undo messages.** When one file is set aside, the server scripts say "1 file".
