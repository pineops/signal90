# Vendors and payment holds

1. Open **Vendors**. Tabs show **Active**, **On hold** and **Inactive** vendors. Each vendor shows its type first. To see one type, pick it in the type box (or **No type**) and choose the search button. Choose **Add vendor** for a new one; **Vendor type** is required.

   ![Vendors](../images/coordinator-admin/16-vendors-and-payment-holds-1-desktop.webp)

2. Open a vendor. The record shows one field per line: contact, phone, billing emails, default rate, minimum billable time and type. Choose **Edit vendor** to change the name, **Vendor type**, contact, phone, billing emails, default rate, **Minimum billable time (hours)** and notes, then **Save vendor**. A vendor without a type needs one before an edit saves. Admins keep the list of types under **Settings**, **Lists**. The notes start **Notes for deputies** on each new detail for this vendor, so deputies see them there: keep anything private out of them. A detail shorter than the minimum is billed at the minimum. Leave the minimum blank to use the agency minimum. A change applies from now on. A detail keeps the vendor minimum it was made with, and when you set, change or clear the minimum, the vendor's open details keep the minimum that applied before: details not canceled that are not yet billed, or billed on an invoice not yet paid or closed. A billed detail sent back or re-timed bills again at that earlier minimum. A canceled detail keeps it too while a late cancellation or sign-up on it is still to bill, or its late cancellation pay is billed on an invoice not yet paid or closed. Other canceled details and paid or closed invoices are left as they are. The audit log shows one entry for the change, listing the details. A detail made after the change uses the new minimum.
3. **Send this vendor's invoices** sets this vendor's schedule, or follows the agency setting. **Email approved invoices to this vendor** decides whether this vendor's invoices are emailed. When it is off, **Approve, don't send** is the first choice at review, and an invoice that skips review is approved but kept back too, until someone chooses **Send now**. See [Invoice review](18-invoice-review.md).
4. **Place payment hold** stops new work for a vendor that does not pay. Give the **Reason** and choose **Place hold**. Future details lock and the people on them are told. **Resolve payment hold** ends it: pick the **Outcome** (**Handled** or **Fix coming**), add an optional **Note** and choose **Resolve hold**.
5. To cancel a detail locked by a payment hold, choose **Cancel detail** on it. If the hold was placed inside the late cancellation window, the form says the people signed up are paid the minimum. Otherwise you can tick **Pay the people signed up the late cancellation minimum**.
6. **Deactivate vendor** turns a vendor off, for example when it closes. Give the **Reason**. The form lists the vendor's upcoming details: tick the ones to cancel (unticked ones stay on), and tick **The vendor canceled** if the vendor is the one canceling. Each ticked detail says whether its people are paid late cancellation pay, judged by its own start, and everyone on it is told. Choose **Deactivate vendor** (or **Deactivate and cancel**). While a vendor is off, its logins cannot sign in and anyone signed in is signed out. **Reactivate vendor**, with a reason, lets them back; canceled details stay canceled. Both are kept in the audit log.

   ![A vendor record](../images/coordinator-admin/16-vendors-and-payment-holds-2-desktop.webp)

The same page has the vendor's locations, site contacts, **Contracts and documents**, **Deputy notes**, **Restricted deputies** (coordinators, admins and assistant coordinators; the restricted person is not told the reason, and a restricted assistant coordinator does not see the reason on their own row) and **Vendor logins** (**Add login** sends an invite).

A restricted deputy no longer sees this vendor's details at all: they leave the lists, and opening one by its number or a link answers as if the detail did not exist, with its roster, activity and deputy notes. A detail they are already on (signed up, waiting on a shorter shift, a backup, worked, billed or paid) stays visible to them. Lifting the restriction shows the vendor's details again. An assistant coordinator who is restricted still sees the vendor's details for office work, but cannot sign up for or work them. If you clear **Remove them from this vendor's future details**, the details they are already signed up for stay as they are. To take an assistant coordinator off those details, a coordinator or admin does it. **Remove them from this vendor's future details** starts ticked. An assistant coordinator who restricts another assistant coordinator on one of this vendor's future details must clear it to save. Or ask a coordinator or admin to restrict them and take them off.

## Vendor logins

The **Vendor logins** card lists each person who signs in for the vendor, with their email and last sign-in. Vendor logins are not on **Users**; you fix them here. Each login has:

- **Edit name**: type the **Name**, choose **Continue**, then **Save name**.
- **Change email** (coordinators and admins): the same steps and rules as on a person's page. See [Changing a sign-in email](24-users-and-ranks.md#changing-a-sign-in-email).
- **Turn off**: give a **Reason** (staff only, kept in the audit log), choose **Continue**, then **Turn off login**. They are signed out and cannot sign in. The vendor and its other logins are not affected.
- **Turn on**: give a **Reason**, choose **Continue**, then **Turn on login**. They sign in with their password, or reset it. A login that never set a password needs **Resend invite** next, and a login of a deactivated vendor cannot sign in until the vendor is reactivated.
- **Resend invite**, while the login never set a password and the vendor is active: choose **Send invite** to email a new invite. Any earlier link still works until it expires.

Each step asks before it changes anything, and every change goes in the audit log.

![The Vendor logins card](../images/coordinator-admin/16-vendors-and-payment-holds-3-desktop.webp)
