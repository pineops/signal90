# Home, To-do and the shared screens

Coordinators and admins see the same tabs and pages as deputies: **Home**, **Details**, **Calendar**, **Billing**, **Messages** and **Profile**, in that order. Your staff work adds the tabs after the line: **To-do**, **Payments**, **Vendors**, **Reports** and **Management**. Admins have every coordinator power, plus the email server, security and API keys. Assistant coordinators see the same tabs, but their **Management** page shows only **Users**, **Special flags**, **W-9s** (while the agency uses W-9s), **Note presets** and **Ops plans**. See [Assistant coordinators](42-assistant-coordinators.md).

## Home

1. You start on **Home**, like a deputy. The **To-do** card at the top shows how many items wait on you and the first few of them. Choose an item to open it, or **Open To-do** for the whole list.
2. Below it are your own sign-ups, goal, hours and the details open for you. They work the same as in the deputy manual. Like a deputy, you see a banner at the top when you have worked details to bill or invoices that need you, and when a message waits for your acknowledgement.

   ![Home with the To-do card](../images/coordinator-admin/01-to-do-3-desktop.webp)

## To-do

1. Open **To-do**. When plans need review, **Ops plans** comes first. Each group has a count: **Vendor requests**, **Sign-up requests**, **Shift requests**, **Date of hire to approve**, **W-9 to review**, **Addresses to review**, **Vendors missing a contract**, **Invoices to review**, **Unfilled, starting within 72 hours**, **Offered spots not taken**, **Messages not acknowledged** (past their due date), **Sign-up locks**, **Left the agency: not billed** and more. Long groups end with a button such as **Show 47 more**.

   ![The To-do page](../images/coordinator-admin/01-to-do-1-desktop.webp)

2. Act from the row, such as **Review**, **Add contract**, **Approve and send** or **Lift lock**, or open the item for the full page.
3. A line such as "3 invoices scheduled to send Fri, Dec 4" tells you about invoices queued for a vendor's send day that is still ahead. It is for information only and is not counted in the to-do total; it links to **Send invoices**. On the send day the vendor moves to the **Send invoices** group.
4. **Date of hire to approve** lists each deputy who entered their date of hire, with the years of service it gives today. Add an optional **Note** and choose **Approve** to set it, or **Deny** to send it back; the deputy is told either way, with your note, and can enter it again after a denial. To set a different date yourself, open the person and use **Date of hire** on their page. See [Users and ranks](24-users-and-ranks.md).
5. Choose **New detail** to post a detail. When the **Sign-up locks** group lists you, its **Open my billing** button takes you to the details to bill or the payments to confirm.
6. **Sign-up locks** lists people who cannot sign up until they bill a detail or confirm a payment. The lock applies to assistant coordinators too, and they can lift it for others, but not for themselves. **Lift lock** lets one of them sign up again for 1 to 30 days, with a **Reason** they are told. While a lift is on, the person is listed under **Lifted sign-up locks** with its end and reason; that group is for information and is not counted in the to-do total. To end a lift early, choose **End or shorten**, enter a **Reason**, and under **Ends** pick **Now** or an earlier day, then choose **End lift** or **Save end**. Every lift the person has ends by then, so an older lift cannot keep the lock lifted. The change goes in the audit log, but the person gets no alert about it, so tell them yourself.
7. **Deputy notes to review** lists the notes deputies wrote for future deputies. Vendors never see them. Choose **Approve** to share a note as written, or **Edit** to change it and then **Approve with changes**. **Deny** opens an optional **Reason for the author**; choose **Deny note**. The deputy is told either way.
8. **Vendors missing a contract** has one row for each vendor with details no contract covers, with how many are past and upcoming (one under way counts as upcoming). A detail stays here after it ends, until a contract is added. Canceled and declined details are left out, and so is a vendor's request that nobody approved before it ended. Choose **Show details** (it shows how many) to list them. **Add contract** opens the vendor's page for one contract that covers all its details; choose a detail to attach a contract to that detail only. See [Attaching contracts and documents](07-attach-contract.md).

## Your staff controls on the shared pages

- **Details** is the same list deputies use. You also get **New detail** (on the List, Calendar and Map views), the **Upcoming**, **Requests**, **Canceled** and **Past** views, every status and person in the filters, each detail's number, and a box beside each detail for **Edit selected**. The filters include **Position type** for everyone. **Only details I'm eligible for** is only for people who sign up as a deputy (personnel and assistant coordinators), so coordinators and admins do not see it.
- A detail's page opens on **Detail**, what deputies see (facts, sign-up, roster). Choose **Manage this detail** for your controls: request decisions, the edit form, hold and release, cancel and reactivate, the roster and sign-up history with assign and remove, officer safety, the ops plan review, attachments and contract, activity, copy and repeat. A vendor request opens on **Manage this detail**.
- Every detail is named by its number: **#9** beside its title (lists, To-do, alerts, invoices) and **Detail #9** at the top of its page and in the audit log. Its address is /jobs/9; older links with a long id still open it. **Go to detail #** on **Details** opens a detail by number.
- **Calendar** keeps the agency-wide view and the people filter. **Billing** is your own billing; agency billing is under **Payments**.

## On a phone

The bottom bar has **Home**, **Details**, **Calendar**, **Billing** and **More**. **More** starts with the training switch, then lists **Map**, **Messages**, **Profile** and **Help**, and your staff sections (**To-do**, **Payments**, **Vendors**, **Reports** and **Management**). Reach To-do from the card at the top of **Home**.

   ![More on a phone](../images/coordinator-admin/01-to-do-2-phone.webp)

> You also have every deputy power. The deputy manual covers signing up, billing and your own profile.
