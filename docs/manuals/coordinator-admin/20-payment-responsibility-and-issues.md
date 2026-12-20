# Payments and payment issues

Every unpaid invoice is someone's turn: the vendor's, the deputy's or a coordinator's, until the deputy confirms payment. The deputy's confirmation closes it as paid, shown as **Paid (confirmed by deputy)**; the vendor's own mark is optional.

1. Open **Payments**. The top shows the **Vendor's turn**, **Deputy's turn** and **Coordinator's turn** totals, and **Scheduled to send**: invoices that are approved but not with the vendor yet. These are invoices queued for the vendor's weekly, every-two-weeks or monthly send, and invoices approved without sending. Its **Send invoices** link opens the send page. Nobody's clock runs on these; the vendor's turn starts when the invoice is sent. **Not billed yet** is the estimated total of details that were worked (or canceled late with pay) and have no invoice yet, with how many. It is an estimate at the scheduled hours, because the hours worked are known only when the detail is billed.

   Below, **Scheduled to send** lists each queued invoice with its send day ("Sends Fri, Dec 4"), and **Approved, not sent** lists those approved without sending, with **Send now**. These were approved but not emailed: the vendor is set to Approve, don't send, or a coordinator chose not to send. Nothing runs until one is sent. Each leaves this list when the deputy marks it paid. Use **Send now** only if the vendor needs a copy. At the bottom, **Not billed yet** lists each of those details with the deputy, vendor, detail number, date and estimate, and **Bill for them** (not on your own; bill that from **Billing**). See [Billing for someone](24-users-and-ranks.md#billing-for-someone).

   ![The Not billed yet list on Payments](../images/coordinator-admin/20-payment-responsibility-and-issues-4-desktop.webp)

2. Narrow the lists with **Filters** (on a phone, choose **Filters** to open them), then **Apply**. **Reset** clears them.
   - **Status**: whose turn it is, **Overdue**, **Vendor reports paid**, **Vendor on hold**, **Scheduled to send** (both lists above), or **Vendor not confirmed** (paid invoices the deputy confirmed that the vendor never marked paid; for information only, never overdue and never on the to-do list). Any checked status matches.
   - **Days waiting on this step**: 0 to 7, 8 to 30, over 30, or a custom range.
   - **Vendor** and **Deputy**: type in the search box to find one, then tick as many as you need.
   - **Invoice date**, **Amount** and **Sent to the vendor**.

   The filters are part of the page address, so **Back** keeps them and you can send the link to someone else.

   ![Payments](../images/coordinator-admin/20-payment-responsibility-and-issues-1-desktop.webp)

3. Choose an invoice number to open its timeline, shown above the lists. Choose **Work this invoice** for its actions.

   ![An invoice opened on Payments](../images/coordinator-admin/20-payment-responsibility-and-issues-2-desktop.webp)

4. When a deputy reports non-payment, an issue opens. Choose **Change whose turn**, set **Waiting on** to the person who must act next, add an optional **Note** and choose **Save**. Choosing **Vendor** emails the vendor's billing addresses, unless the agency turned that email off or the vendor has no billing email. Signal 90 sends it within about a minute. If outgoing email is paused at that moment, it is kept in the **Outbox** (only admins can open it) instead and is not sent later when email is turned back on: contact the vendor yourself. To add a note on its own, choose **Add a note**; tick **Staff only (the deputy does not see it)** to keep it from the deputy.
5. To finish it, choose **Close issue** and pick the **Outcome**: **Paid**, **Resolved, the invoice continues** or **Written off**. The button then reads **Close as paid**, **Resolve issue** or **Write off** to match. A write-off needs a **Reason**.
6. An invoice with no open issue, sent or approved without sending, has **Close**. Pick the **Outcome** (**Paid** or **Written off**), give a **Reason** and choose **Close as paid** or **Write off**.

Overdue vendors can be put on a payment hold. See [Vendors and payment holds](16-vendors-and-payment-holds.md).

## Paid invoices

Choose **Paid** above the lists to see paid and written-off invoices, newest first, 50 to a page (**Newer** and **Older** move between pages). Each row has the invoice number, which opens the invoice, the deputy, vendor, detail and its date, the invoice date, the amount, its status (such as **Paid (confirmed by deputy)** or **Written off**), and **View** and **PDF** for its PDF. Its **Filters** are **Invoice number**, **Vendor**, **Deputy** and **Invoice date**. A number finds the invoice with or without its prefix, under an earlier prefix too. Choose **Unpaid** to go back.

![The Paid view](../images/coordinator-admin/20-payment-responsibility-and-issues-3-desktop.webp)

## Response times and reminders

**Management**, **Billing and invoices** sets how long each side has before its turn is overdue: **Vendor response time on payment issues (days)** (30 by default), **Deputy response time on payment issues (days)** (30) and **Coordinator response time on payment issues (days)** (7). When the coordinators' turn is overdue, every coordinator and admin gets an alert.

**Management**, **Reminders and locks** has two more settings:

- **Remind vendors about unpaid invoices** (off by default): when the vendor's turn is overdue, its billing emails get one reminder. The invoice's timeline says whether the reminder was queued, or why not. "Reminder emailed to the vendor" means it was queued; while outgoing email is paused, it is kept in the **Outbox** (only admins can open it) instead of sent. The reminder is decided once, at the first daily check (7:10 AM) after the vendor's turn becomes overdue. Switching this on before that check still sends the reminder; switching it on after sends nothing for that invoice, so contact those vendors yourself. The invoice's timeline shows whether a reminder was queued.
- **Lock sign-up until a deputy confirms payment**: **Never**, **When the vendor reports paying** (the default) or **For every invoice**. With **When the vendor reports paying**, a deputy who has not confirmed a payment the vendor reported within the deputy response time cannot sign up. **For every invoice** also locks them when they have not confirmed a sent invoice within the vendor and deputy response times added together, even if the vendor reported paying it. An open issue never locks.
