# Email messages

Every email the app sends starts with a built-in message. Coordinators and admins can change the subject and the text of each one.

1. Open **Management**, then **Reminders and locks**. Below the reminder settings, **Email messages** lists every email in groups such as **Sign-in and account**, **Detail reminders**, **Details** and **Invoices to vendors**. Each one says who gets it and when it goes out, and **Changed** marks the ones the agency has edited. A changed message has a small **Reset to default** beside it; choose it, then **Reset**, to put the built-in message back (**Keep mine** leaves it as it is).

   ![Email messages](../images/coordinator-admin/36-email-messages-1-desktop.webp)

2. Choose a message to open it. Change the **Subject** and the **Message**. Leave a blank line between paragraphs. Web addresses you type become links.
3. To add a fact that changes with each email, such as the detail number or the person's first name, put the cursor where it goes and choose its button under **Insert placeholder**. It appears as, for example, `{{detail.number}}`. A paragraph whose placeholders are all empty is left out, so a line like "Note: {{reminder.note}}" disappears when a detail has no note.

   ![Editing the detail reminder](../images/coordinator-admin/36-email-messages-2-desktop.webp)

4. **Preview** shows the email with sample details as you type.
5. Choose **Send me a test** to send it, with the sample details, to your own email address. In training mode it goes to the email outbox. While outgoing email is paused, a coordinator's test is kept in the **Outbox** instead, and the page says so; an admin's test still goes out.
6. Choose **Save message**. It is used from the next email on. The page shows who changed it and when, and every change is kept in the audit log with the wording before and after.
7. **Reset to default** puts back the built-in message.

When a release adds a line to a built-in message and your edited message does not have it, the editor says so above the message, for example "The default message now includes: Where to say it is already paid." Your edited text is never changed for you: add it with its **Insert placeholder** button, or choose **Reset to default**. A line you removed on purpose is not named.

## Rules that keep email safe

- **Required facts stay.** The sign-in code, the account setup link, the password reset link, and the invoice number and amount in invoice emails cannot be removed. Saving without one says, for example, "The sign-in code must stay in this message."
- **Admins only.** Sign-in code, invitation, password reset, sign-in email changed, test email and email server alerts can be changed only by admins. Coordinators can open them, preview them and send themselves a test.
- **Confidential details.** Messages for confidential details are separate, and they can use only the date and time. Saving one with the title, location, vendor, description or note is refused, so nothing about the detail leaves the app.
- **Only listed placeholders.** A placeholder the message does not offer, or a missing brace, is refused when saving.
- **Facts are shown as text.** A vendor name or a description can never add a link or change the layout of the email.

## What each email says

Each alert email has its own built-in wording, with the facts that matter for it:

- **Detail emails** (a detail changed, canceled or reactivated, a spot offered, an assignment, an ops plan) name the detail by number and title, its date and times, the place and the vendor, then what happened.
- **Invoice emails** (an invoice waiting for review, edited, sent back, reported paid, a payment issue) name the invoice number, who billed it, the vendor, the detail and its date, the hours and the amount. For example: "Invoice ED-000004 from Jordan Example is waiting for review".
- **Other emails** (messages, W-9s, the access review) say what happened and what to do.

![The invoice review message with its own facts](../images/coordinator-admin/36-email-messages-3-desktop.webp)

Each message's **Insert placeholder** buttons offer only the facts that message has, and **Preview** uses a sample of that message's own kind. `{{alert.body}}` is the alert's own words, such as what changed. Links in every email open the detail or invoice by its number (/jobs/1042, /invoices/ED-000004).

The default **Invoice to the vendor**, **Revised invoice to the vendor** and **Invoice batch cover email** have no link to the invoice online, no "reply to this message" line and no offer of another format: vendors do not use the website, and the agency has no other format to send. The placeholders **Link to the invoice online** (`{{invoice.onlineLine}}`), **Offer of another format** (`{{invoice.formatLine}}`) and **Link to the invoices online** (`{{batch.onlineLine}}`) are still there for a message you edit, and an edited message that uses them keeps working. The editor does not ask you to add them back.

The default **Payment reminder to the vendor** ends with **Where to say it is already paid** (`{{invoice.alreadyPaidLine}}`): "If you have already paid, please let us know at" the billing reply-to address from **Agency profile**, or the agency's **Email** when that is blank. The line is left out when neither is set. A reminder you edited earlier keeps its own words, which may still say to mark the invoice paid in the vendor portal: add the line with its placeholder button, or choose **Reset to default**.

The default **Invoice batch cover email** says "The summary and every invoice are in the attached PDF." A batch message the agency edited earlier keeps its own words, which may still say each invoice is a separate PDF: change that line, or choose **Reset to default**. **W-9s sent in a later email** is the email that carries W-9s that did not fit in the invoice email. Its **Which email of several** placeholder (`{{part.label}}`, for example "part 2 of 3") and its W-9 lines must stay.

Messages for confidential details keep their own wording, with only the date and time. A message the agency already edited keeps its words; only messages at their default take the built-in wording.

Push and in-app alerts keep their own short, fixed wording, and say the specific thing, for example "Invoice ED-000004 from Jordan Example, $420.00".
