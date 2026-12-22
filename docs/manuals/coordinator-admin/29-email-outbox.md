# The email outbox

In training mode, on the staging site, and while an admin has paused outgoing email, Signal 90 keeps email instead of sending it. The **Outbox** shows what would have gone out. Who can open it depends on where you are:

- **Training mode**: coordinators and admins.
- **The live site while outgoing email is paused**, and **the staging site**: admins only. Coordinators do not see it there.

1. Open **Outbox** (under **More** on a phone). It is listed only where you can open it.
2. Each message shows when, who it was for, the subject and any attachments. Choose **Show message** to read it. The newest 100 messages are shown.

   ![The Outbox](../images/coordinator-admin/29-email-outbox-1-desktop.webp)

Nothing in the Outbox was sent to anyone. On the live site, the Outbox is not shown and email is sent normally, except while outgoing email is paused: then admins see the Outbox, and it holds what was kept instead of sent. Invoices are never kept there: each one fails with the reason and can be sent again (see [Email server and security](31-email-server-and-security.md)).

On the staging site only admins see the Outbox, because it also holds everyone's sign-in codes, password reset links and invites. Outside training mode, each time the Outbox is opened it is kept in the audit log as "Outbox opened".
