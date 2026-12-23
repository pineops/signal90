## Personnel
- **New password, new calendar link.** Setting a new password with a reset link ends your calendar link. Make a new one under Calendar link on Profile, and replace the old one in your phone calendar.

## Admins
- **A password reset revokes your API keys.** When an admin sets a new password with a reset link, every API key that admin made stops working at once, and the audit log shows each one with the reason "Password reset". Make new keys for any system that still needs one. This stops someone who got into an admin's email from leaving the old keys running.
