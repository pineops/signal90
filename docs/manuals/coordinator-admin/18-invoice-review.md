# Reviewing invoices

Which invoices come to a coordinator depends on the **Invoice review** setting (see [Settings](25-settings.md)). By default only invoices whose hours the deputy changed wait for review; an invoice billed at the scheduled hours goes to the vendor without one. A re-bill after a send back, times far past the schedule, or times that overlap another billed detail always wait for review; the invoice's timeline says why under **Held for review**. Nothing in review reaches the vendor until it is approved and sent.

1. On **To-do**, **Invoices to review** lists them. You can act from the row.

   ![Invoices to review](../images/coordinator-admin/18-invoice-review-1-desktop.webp)

2. Open the invoice to check the hours, rate and total against the detail. Beside the status, one line says how and when it goes to the vendor, such as **Waiting for review (agency reviews every invoice)** or **Sent right away when billed**. Above the buttons, another says where approving sends it, such as **Approve and send: goes to the vendor now** or **Approve for the next send: the weekly send on Fri, Dec 4**. Deputies do not see these lines.
3. Choose one:
   - **Approve and send**: approves it and emails it to the vendor. When the vendor is batched, the button reads **Approve for the next send** and the invoice waits for the batch.
   - **Approve, don't send**: approves it but keeps it back. The vendor cannot see it until it is sent.
   - **Edit**: change the worked times, rate or minimum hours for this invoice, with a reason. New worked times follow the same rules as billing: no end in the future, and no time from 1:00 to 1:59 AM on the night clocks fall back. When new times overlap another detail the deputy billed, or run far past the schedule, the saved message says so. The vendor gets a revised invoice with the same number. When the invoice carries a W-9 and was already sent, saving asks you to choose **Send with the W-9** first, because the revised email carries it again. A new rate outside the agency rate range also needs a **Reason for a rate outside the agency range**, kept in the audit log.
   - **Send back**: return it to the deputy with a comment. A worked detail that was canceled or declined after it was billed cannot be billed again, so its invoice is not sent back: use **Edit** instead.

   ![An invoice waiting for review](../images/coordinator-admin/18-invoice-review-2-desktop.webp)

   Each vendor's **Email approved invoices to this vendor** switch decides which choice comes first. You can still pick either one each time.

4. While an approved invoice waits for the vendor's next send, its page has **Take out of the send**, **Edit** and **Send back**, and so does its row on **Send invoices** (see [Batches and the Send invoices page](19-sending-invoices.md)). **Take out of the send** returns it to review: edit it, approve it again or send it back to the deputy. The vendor sees nothing. An invoice paid on the spot that waits to go with the batch has the same three, until it is sent:
   - **Take out of the send**: it stays paid and closed, and the vendor gets no copy with this send. **Send paid invoice** can still send it later.
   - **Edit**: it stays paid, and the vendor gets the corrected copy with the next send.
   - **Send back**: the payment recorded on the spot is cleared. The deputy fixes the hours, bills again on the same number and records the payment again.

   A paid invoice a coordinator closed, rather than one paid on the spot, has only **Take out of the send**. Its PDF prints PAID with the date you closed it, and no payment method or reference.

   Taking an invoice out goes on its timeline as **Taken out of the send**, which the vendor does not see, and in the audit log.

5. Later, on a sent invoice:
   - **Send now** sends an approved invoice that was kept back (**Send now, with the next batch** when the vendor is batched).
   - **Send paid invoice** sends an invoice paid on the spot, or one you closed as paid, marked Paid with $0.00 due (**Send paid invoice with the next batch** when batched).
   - **Resend invoice** sends it again. **Also send to** adds one extra email address for this resend only. The W-9 never goes to that extra address. When the invoice carries a W-9, choose **Send with the W-9** to confirm, as for a first send.
   - **View PDF** shows the invoice in the page, with its text readable by a screen reader. **Download PDF** saves a copy. On **Payments**, each invoice has **View** and **PDF** too.

   ![A sent invoice](../images/coordinator-admin/18-invoice-review-3-desktop.webp)

> A coordinator may handle their own invoices. Every action is logged.
