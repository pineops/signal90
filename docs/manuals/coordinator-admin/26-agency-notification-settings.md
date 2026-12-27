# Agency notification settings

Switch Email and Push on or off for each kind of alert and each group: vendors, deputies and personnel, assistant coordinators, coordinators, and admins.

1. Open **Management**, then **Notifications**.
2. Each row is one kind of alert, such as **Detail changed** or **Detail canceled**. Turn the switch for a group's Email or Push on or off. A dash means that group never gets that alert.

   ![Notification settings](../images/coordinator-admin/26-agency-notification-settings-1-desktop.webp)

3. Changes save as you go.

Each office role has its own columns: **Assistant coordinators**, **Coordinators** and **Admins**. Most office alerts go to all three. The access review reminder goes to coordinators and admins only. The server alerts (backup overdue, disk nearly full, email secret expiring), the email server replaced alert and the test email go to admins only.

On a phone or tablet, each kind of alert is a block with a line for each group that gets it.

While your agency does not use W-9s, the W-9 alert rows are hidden. Their switches are kept and come back as they were when W-9s are turned back on.

## What people see

- When a switch is on, each person's own alert choices still apply.
- When a switch is off, their Profile shows that box greyed out with **Turned off by your agency**.
- An assistant coordinator, coordinator or admin who works a detail gets the same alerts as a deputy about it, under the **Deputies and personnel** switches. For an alert both groups get (ops plans, messages, an invoice email that failed), one about their own work (their ops plan as Incident Commander, their invoice, a message to them) goes out if either their group's switch or the **Deputies and personnel** switch is on.
- A deputy who manages a vendor gets that vendor's request alerts under the **Coordinators** switches. A cancellation request is the exception: it goes to assistant coordinators, coordinators and admins only.
- The in-app inbox always keeps a record.
- Sign-in codes, invites, password resets, the sign-in email changed notice and the invoice email itself are always on.
- A new message goes by email and push to deputies, assistant coordinators and coordinators, unless they change it on their Profile. Admins get it by push only until they tick its **Email** box. The **Message received** switches here still turn the email off for a whole group.
- Messages from coordinators go by email and push whatever the switches and each person's own choices. Push reaches only devices where the person turned on **Push alerts** (see [Add Signal 90 to your phone](../deputy/28-add-to-phone.md)), and while outgoing email is paused the email is kept in the **Outbox** (only admins can open it) instead of sent.
- The notice that someone's account was suspended goes only to their in-app inbox, never by email or push.

To change what an email says, rather than whether it goes, see [Email messages](36-email-messages.md).
