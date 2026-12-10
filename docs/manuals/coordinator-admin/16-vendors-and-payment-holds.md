# Vendors and payment holds

1. Open **Vendors**. Tabs show **Active**, **On hold** and **Inactive** vendors. Choose **Add vendor** for a new one.

   ![Vendors](../images/coordinator-admin/16-vendors-and-payment-holds-1-desktop.webp)

2. Open a vendor. The record shows one field per line: contact, phone, billing emails, default rate, minimum billable time and type. Choose **Edit vendor** to change the name, contact, phone, billing emails, default rate, **Minimum billable time (hours)** and notes, then **Save vendor**. A detail shorter than the minimum is billed at the minimum. Leave the minimum blank to use the agency minimum. A change applies from now on. A detail keeps the vendor minimum it was made with, and when you set, change or clear the minimum, the vendor's open details keep the minimum that applied before: details not canceled that are not yet billed, or billed on an invoice not yet paid or closed. A billed detail sent back or re-timed bills again at that earlier minimum. A canceled detail keeps it too while a late cancellation or sign-up on it is still to bill. Other canceled details and paid or closed invoices are left as they are. The audit log shows one entry for the change, listing the details. A detail made after the change uses the new minimum.
3. **Send this vendor's invoices** sets this vendor's schedule, or follows the agency setting. **Email approved invoices to this vendor** decides whether this vendor's invoices are emailed. When it is off, **Approve, don't send** is the first choice at review, and an invoice that skips review is approved but kept back too, until someone chooses **Send now**. See [Invoice review](18-invoice-review.md).
4. **Place payment hold** stops new work for a vendor that does not pay. Give the **Reason** and choose **Place hold**. Future details lock and the people on them are told. **Resolve payment hold** ends it: pick the **Outcome** (**Handled** or **Fix coming**), add an optional **Note** and choose **Resolve hold**.
5. To cancel a detail locked by a payment hold, choose **Cancel detail** on it. If the hold was placed inside the late cancellation window, the form says the people signed up are paid the minimum. Otherwise you can tick **Pay the people signed up the late cancellation minimum**.

   ![A vendor record](../images/coordinator-admin/16-vendors-and-payment-holds-2-desktop.webp)

The same page has the vendor's locations, site contacts, **Contracts and documents**, **Deputy notes**, **Restricted deputies** (coordinators, admins and assistant coordinators; nobody is told the reason) and **Vendor logins** (**Add login** sends an invite).

A restricted deputy no longer sees this vendor's details at all: they leave the lists, and opening one by its number or a link answers as if the detail did not exist, with its roster, activity and deputy notes. A detail they are already on (signed up, waiting on a shorter shift, a backup, worked, billed or paid) stays visible to them. Lifting the restriction shows the vendor's details again. An assistant coordinator who is restricted still sees the vendor's details for office work, but cannot sign up for or work them.
