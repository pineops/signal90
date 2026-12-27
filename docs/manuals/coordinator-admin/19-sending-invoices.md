# Batches and the Send invoices page

Invoices can go out right away, or in a batch weekly, every two weeks or monthly. Each vendor can have its own schedule.

1. Set the agency's schedule in **Management**, **Billing and invoices** (**Send approved invoices** and the send days). For one vendor, open the vendor and pick **Send this vendor's invoices**. The top of the vendor's record shows **Invoices go** (marked **agency default** when the vendor has no schedule of its own) and **Email approved invoices**, with a **Change** link. **Payments** shows each vendor's schedule under its name.

   ![A vendor's send schedule](../images/coordinator-admin/19-sending-invoices-2-desktop.webp)

2. Open **Payments** and choose **Send invoices**. Each vendor with invoices ready shows its schedule, who the batch is emailed to (**Emailed to**, the vendor's billing emails), the invoices and the total. A vendor with no billing email shows **No billing email on file** and a link to the vendor's page, where you add one before sending. When nothing is queued, the page says which vendors are on a batched schedule, with links to **Billing settings** and to each vendor.
3. Each invoice's number opens its page. To change one before it goes, use the buttons on its row, the same steps as on the invoice's page (see [Reviewing invoices](18-invoice-review.md)):
   - **Take out of the send** returns it to review, off this batch. One paid on the spot stays paid and is not sent.
   - **Edit** changes the hours, rate or minimum hours, with a reason. One paid on the spot stays paid, and the vendor gets the corrected copy with the batch.
   - **Send back** returns it to the deputy with a comment. On one paid on the spot, the payment recorded is cleared and the deputy records it again.

   An assistant coordinator sees no buttons on their own invoice.
4. If you want, switch on **Attach W-9s for every deputy in this batch** to send each deputy's approved W-9 with their invoice. It shows only when W-9s are uploaded in Signal 90; when they are kept outside, no W-9 is attached and invoice emails say the payee's W-9 is on file instead. A W-9 waiting for review, rejected, with no copy in Signal 90 (recorded as received, or its file deleted), or (for a vendor that needs one signed this year) signed in an earlier year never goes; **No W-9 that can go** names those deputies. Each W-9 sent this way is emailed to the vendor, outside Signal 90's encryption, and cannot be recalled. Choose **Send their invoices without a W-9** or **Hold their invoices for a later send**. Only the W-9s the confirm line counts go: if one becomes able to go after the page loaded, the send is refused and you reload **Send invoices** to confirm it, and one approved after you send stays off that email.
5. An invoice marked **Held for the detail** waits until every deputy on its detail has billed and none of their invoices is in review. This follows **Hold a detail's invoices until every deputy has billed** under **Billing and invoices** (on by default). The batch says what each detail is waiting on. To send those too, turn on **Also send the invoices on hold** and give a **Reason for sending early**.
6. Batches do not go out by themselves. On the send day, coordinators get an alert, "Invoices are ready to send". Choose **Send (number) invoices to (vendor)**. Before the send day the button reads **Send early (number) invoices to (vendor)**, and you type a **Reason for sending early** first.
7. Check the count, the total, the vendor and the W-9s, then choose **Send now**, or **Back** to change something. When a W-9 is going, the check says it emails their tax information outside Signal 90's encryption. Sending one invoice that carries a W-9 (**Approve and send**, **Send now** or **Send paid invoice**) asks the same first, and you choose **Send with the W-9** or **Back**. If a W-9 became able to go after the page loaded (approved since, for one), nothing is sent and you are asked to reload the page, so you can confirm it first.

   ![Send invoices](../images/coordinator-admin/19-sending-invoices-1-desktop.webp)

Each batch goes in one email with one PDF: a summary that lists every invoice and the grand total, then each invoice on a page of its own. Each deputy's W-9 goes once, however many of their invoices are in the batch. An invoice paid on the spot adds $0.00 to the total. Sending cannot be undone; the vendor's time to pay starts then.

## Large W-9s

Mail servers refuse emails that are too large, so an invoice email attaches at most 7 MB. The invoices PDF goes first, then as many W-9s as fit. W-9s that do not fit follow in more emails, marked "part 2 of 3" and so on, and the first email says which W-9s follow. A single invoice works the same way: when the invoice and the W-9 together are too large, the W-9 follows in a second email.

A W-9 larger than 7 MB on its own is not emailed. The email says it is too large, and coordinators get an alert naming the deputy, so you can send it another way. If the mail server does not accept a later email after three tries, the W-9s in it and in any emails after it are not sent, and the same alert names them. The invoices still count as sent, and those W-9s are not sent again by themselves. A W-9 counts as sent with an invoice only when its email went.

## Quotes before a detail

Some vendors ask ahead of time who is working a detail, so they can prepare checks, cash or payroll. Others need the full price up front. A quote shows what each deputy's invoice would say if they work their scheduled hours, and a price for each vacant position, so its total covers the whole detail.

1. Open the detail. In **Manage this detail**, choose **Print quote**. It shows for a detail that has not ended, even with nobody signed up yet. A detail on hold or not yet released can still be quoted; a canceled one cannot.
2. To add each deputy's W-9, tick **Include W-9s** first. It shows only when W-9s are uploaded in Signal 90. Only an approved W-9 that an invoice to this vendor could carry is added; a deputy without one gets **No W-9 on file** on their page, and one whose W-9 on file has no copy in Signal 90 gets **W-9 on file with the agency, not attached**. For a vendor that needs a W-9 signed this year, an older one is not added and the page says so.
3. The PDF downloads. The first page lists the detail, the vendor, a line per deputy with the amount, a line for each vacant position, such as **Vacant, Deputy Sheriff**, and the total. Then each deputy has a page laid out like their invoice, titled **Quote** and marked **Quote for detail #** with the detail number. Their W-9 follows their page when you asked for it.

Only deputies signed up are named. Backups and requests for a shorter shift that are not confirmed yet are left out, and the position they are waiting for shows as vacant. Each deputy's hours are their own planned times when they set them, otherwise the detail's times, with the same minimum hours, rounding and rate the invoice uses. A vacant position is priced at the detail's full hours and that position's rate, and has no page of its own. A deputy with no mailing address shows **Mailing address not on file**.

A quote is an estimate. The invoice sent after the detail is the amount due. Every quote printed, and every W-9 added to one, is in the audit log.
