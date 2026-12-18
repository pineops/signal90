# Canceling and reactivating a detail

## Canceling

1. Open the detail, choose **Manage this detail**, then **Cancel detail**.
2. Type the **Reason**. Everyone on the detail is told. The vendor gets an email too, unless that alert is switched off.
3. If you are canceling for the vendor, tick **The vendor canceled (late cancellation pay applies inside the window)**. Inside the window (24 hours by default) the people on it are then paid the late cancellation hours: the minimum billable time by default, or the scheduled hours if the agency chose that under **Management**, **Billing and invoices**. Scheduled hours are rounded like any invoice and never fall below the detail's, vendor's or agency's minimum, so a one-hour detail with a three-hour minimum pays three hours. Coordinators and admins see this choice; a vendor manager does not.
4. If people already billed the detail, their invoices are listed. Tick **Cancel these invoices. Each person bills again at the late cancellation hours.** to send them back: each person bills again as a late cancellation, at the late cancellation hours, on the same invoice number, and the vendor is emailed about any invoice it was already sent. Paid and written-off invoices cannot be canceled this way. Leave it unticked to keep the invoices as billed.
5. Choose **Cancel detail** again to confirm.
6. To waive late cancellation pay afterwards, open the canceled detail, type a **Reason to waive late cancellation pay** and choose **Waive late cancellation pay**. The people are told.

Signal 90 decides late cancellation pay itself, from who cancels and when:

- **The vendor cancels**, or you record the vendor's cancellation: paid inside the window.
- **The detail is locked by a payment hold**: paid when the hold was placed inside the window, or when you choose to pay.
- **The detail has started or ended**: it can still be canceled, and while the agency has a **Minimum billable time**, everyone on it stays billable at the late cancellation hours. A coordinator or an admin can waive that pay, with a reason, for example when the cancellation was made in time but reached Signal 90 late. It is kept in the audit log.
- **The agency cancels before the start**: no pay.

   ![Canceling a detail](../images/coordinator-admin/11-canceling-and-reactivating-2-desktop.webp)

A deputy who manages a vendor and cancels one of its details inside the vendor cutoff (24 hours before the start by default) sends you a cancellation request instead. So does one who is signed up on the detail when canceling it would pay late cancellation. It is on your **To-do** and on the detail with the reason: choose **Approve cancellation** to cancel it, or choose **Decline**, type a **Reason for the deputy** and choose **Keep the detail**. An approved request counts as the vendor's cancellation at the time the deputy asked: inside the late window the people on it are paid the late cancellation hours. Reactivating a detail closes any cancellation request still waiting on it, and the deputy is told.

### Canceling a series from one date on

On a detail that is part of a series, **Cancel this and later dates** (under **Cancel detail**) cancels this date and the later ones together. Every date is ticked to start; untick the ones to keep. Type one **Reason** for all of them. Each ticked date says whether its people are paid late cancellation pay, judged by that date's own start, and the line under the list counts the dates that owe it. **The vendor canceled** and the choice to cancel billed invoices apply to every ticked date. On a date locked by a payment hold, pay follows the hold rule; to choose to pay anyway, cancel that date by itself. Choose **Cancel** to confirm. Each date alerts its own people, as when you cancel it by hand. Reactivating stays one date at a time.

Vendor managers and the vendor's own logins can do the same for the dates they could cancel one by one. A vendor manager's dates inside the vendor cutoff, and those that would pay them late cancellation, go to you as cancellation requests.

Canceled details are under **Details**, **Canceled**.

![Canceled details](../images/coordinator-admin/11-canceling-and-reactivating-1-desktop.webp)

## Reactivating

You can bring back a canceled detail before its end time.

1. Open it and choose **Reactivate detail**.
2. Read **Who is told**: the people who were on it and the vendor. Type the **Reason**. It is kept in the detail's history for coordinators and admins.
3. Confirm. The detail starts fresh, with an empty roster, under the normal release rules. Anyone who still wants it signs up again.

   ![Reactivate detail](../images/coordinator-admin/11-canceling-and-reactivating-3-desktop.webp)

Any late-cancel pay not yet billed is canceled. Once late-cancel pay has been billed, which can happen only after the end time, the detail can no longer be reactivated.
