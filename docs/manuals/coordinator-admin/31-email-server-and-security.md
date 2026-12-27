# Email server and security (admins)

These pages are for admins only. Coordinators cannot open them.

1. Open **Management**. The **System** section, shown only to admins, links to **Email**, **Security**, **Blocked addresses** and **API access**.

   ![System](../images/coordinator-admin/31-email-server-and-security-1-desktop.webp)

2. **Email** sets the mail server Signal 90 sends from. Choose the **Provider** and fill in the server details, then send a **Test email** after any change. **From address** is the address mail comes from, such as noreply@your-county.example. **Sender name** is the name people see on every email; leave it blank to use the agency name (or "Signal 90" when no agency name is set). Changing the SMTP **Host** removes the saved **Password**, so enter the new server's password with it. For Amazon SES, enter the **API key** as ACCESS_KEY_ID:SECRET_ACCESS_KEY, or save no key to send with the server's own AWS role (ask the person who runs the server which one to use). Without **Use TLS from the start**, the server must switch the connection to TLS before anything is sent, or the mail is refused; only a server on the same machine as Signal 90 may skip TLS.

   For **Microsoft 365**, your IT staff register Signal 90 as an app in Microsoft Entra and let it send from one mailbox. Enter that mailbox as the **From address**, then the **Tenant ID**, **Client ID**, **Client secret** (its value, not its ID) and **Secret expires**, the day the secret ends. A new tenant or client ID needs its own secret. Every admin is reminded 30 and 14 days before that day, then daily from 7 days before. Without a new secret all email stops, sign-in codes included, so enter the new one with its date while you can still sign in. The SMTP server you used before stays saved, so you can switch back by choosing **SMTP server** as the provider. The steps for IT are in the self-hosting guide, "Email through Microsoft 365".

   ![The Microsoft 365 app on the Email page](../images/coordinator-admin/31-email-server-and-security-3-desktop.webp)

   **Pause outgoing email**, on the same page, stops email for the whole agency, for example while the mail server is being changed. Switch it on and the page and Management show **Paused**. While paused:
   - Sign-in codes, invites and password resets still go out, so everyone can sign in. A **Test email** also still goes out.
   - Alerts, reminders and other messages are kept in the **Outbox** (under **More** on a phone) instead of sent. They are not sent later.
   - Invoices are not emailed. Each one fails with the reason "Outgoing email is paused" and can be sent again once email is back on. **Send now** (on one invoice or on a batch), **Send paid invoice** and **Resend** are refused with that reason, and nothing is marked sent.
   - Push notifications still arrive.

   Switch it off to send email again. Each change is recorded in the audit log.
3. **Security** sets sign-in rules, such as how long a sign-in code lasts, how long a trusted device stays signed in, and **Lock accounts unused for (days)**: an account not signed in for that long must reset its password.
4. Under **Require emailed sign-in codes**, each role has a switch: **Coordinators**, **Assistant coordinators**, **Deputies** and **Vendors**. All are on to start. After an upgrade from an earlier version, **Assistant coordinators** starts the same as **Coordinators**, so it is off if coordinator codes were off; check it and switch it on if assistant coordinators should need a code. **Admins** always need a code and cannot be switched off, because admins can change the email server and security settings and export all data. To turn a role off, switch it off and choose **Save sign-in codes**. A warning explains that the site holds W-9s with Social Security numbers and pay records; choose **Turn off codes** to confirm or **Keep codes on**. The change applies at each person's next sign-in, people already signed in stay signed in, and it is recorded in the audit log. A person who signs in without a code stays signed in for 12 hours at most.

   ![Security](../images/coordinator-admin/31-email-server-and-security-2-desktop.webp)

5. **Blocked addresses** lists the networks that cannot sign in right now. When 15 sign-ins fail within 15 minutes from one network, across all accounts, that network cannot sign in, ask for a code or request a password reset for 15 minutes, even with the right password. If it happens again within a day, the block lasts 1 hour, then 24 hours each time after that. Each entry shows the address (an IPv6 address shows as its whole network, ending in /64), how many times in a row it has been blocked, the time left and when the block started. Choose **Lift** to end a block early, for example when an office mistyped a password many times. Each block and each lift is recorded in the audit log. **Your address as Signal 90 sees it** shows your own address; if the page says the ban is off for it, tell the person who runs the server.
6. **Trusted office addresses**, on the same page, is for offices where many people sign in from one shared address. Enter the **Address or range** (such as 203.0.113.7, or 203.0.113.0/24) and a **Name** (such as Main office), then choose **Add trusted address**. Signed in at the office, choose **Use my address** to fill in your own. The block never counts or blocks a trusted address, and a block in force on it ends at once; each account still has its own limit on failed sign-ins. **Remove** stops trusting it. Admins only; each change is recorded in the audit log.

Installing, backups, updates, restore, key rotation and the first mail server are covered in the operations and self-hosting guides that come with Signal 90. They are written for the person who runs the server; ask them if you need one of those tasks.
