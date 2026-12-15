# Assistant coordinators

An assistant coordinator is a role between a deputy and a coordinator. It suits someone who helps run the office but should not change how the agency is set up. It is a role, not a rank. They keep a deputy rank and can still work details.

## What they can do

- Create, change, cancel and reactivate details, and assign and remove deputies. They can use the same rule overrides a coordinator can, and each one is audited the same way. Not for themselves: they cannot assign themselves past a rule, or override a schedule conflict on their own sign-up when they change a detail. A coordinator or another assistant coordinator does it.
- Manage deputy accounts: invite deputies, edit them, send a password reset, sign them out everywhere, suspend and deactivate them. They can also edit, suspend and deactivate other assistant coordinators, and change the rank of a deputy or another assistant coordinator.
- Manage vendors, locations, contacts, contracts, requests and restrictions, and place and lift vendor payment holds. On a vendor's **Vendor logins** card they can **Edit name**, **Turn off**, **Turn on** and **Resend invite**, but not **Change email**.
- Do all the billing work: invoice review and approval, payments, sending invoices and **Take out of the send**, payment issues and billing locks (**Lift lock**). They can **Bill for them** on a deputy's worked detail. See [Users and ranks](24-users-and-ranks.md#billing-for-someone).
- Waive pay rules, review, record and request W-9s, grant special flags and decide flag requests.
- Decide sign-up, shift and date of hire requests, and review addresses.
- Message everyone, and require an acknowledgement. Their message always arrives by email and push, like a coordinator's.
- Run every report, earnings included, and use **To-do**, **Note presets** and the ops plan library.
- See every confidential detail, mark a detail confidential and get confidential alerts. See [Confidential details](35-confidential-details.md).

## What they cannot do

- Change anyone's role, or touch a coordinator or admin account.
- Change anyone's sign-in email, their own included. A coordinator or admin does it.
- Open **Ranks**, **Access review**, **Seasons and caps**, **Release**, **Sign-up**, **Vendor limits**, **Ops plan review settings**, **Billing and invoices**, **Reminders and locks** (including email messages), **Position types**, **Shift teams**, **Job types**, **Vendor types**, **Payment methods**, **Agency profile**, agency **Notifications**, **Map**, **What's new**, **Audit log**, **Files** or anything under **System**.
- Create or remove special flag types. They can grant a flag and decide a flag request.
- Open the **Audit log** report.
- Agree to or deny an ops plan, unless they are on the reviewer list, like any deputy. They can read the ops plan library.

Their **Management** page shows only **Users**, **Special flags**, **W-9s** (while the agency uses W-9s), **Note presets** and **Ops plans**. A page they cannot use says "Coordinators and admins only", or tells them to ask a coordinator or admin.

![Management for an assistant coordinator](../images/coordinator-admin/42-assistant-coordinators-1-desktop.webp)

## Their own record

For their own record, an assistant coordinator is treated as a deputy:

- Their date of hire and their shift go through approval.
- Vendor restrictions and the shift-required check apply to them. A restricted vendor's details stay visible to them for office work, but they cannot sign up for or work them.
- Their mailing address locks the way a deputy's does.
- They cannot decide their own requests, and they cannot set their own rank or flags.
- They cannot lift or override their own billing lock, approve or close their own invoice or take it out of the send, bill their own detail with **Bill for them** (they bill it from **Billing**), review their own W-9, waive their own pay rules or lift their own suspension. A coordinator or another assistant coordinator does it.
- They cannot send or resend their own invoice. A batch they send leaves it out, and it stays queued. A coordinator or another assistant coordinator sends it.
- They cannot pay themselves late cancellation pay. On a detail they are signed up for, they can cancel only when the cancel pays nobody: not with the pay box on a held detail, not as the vendor's cancellation, and not once the detail has started when the agency pays its minimum billable time. A coordinator or another assistant coordinator cancels it.

A billing lock applies to them like any deputy who works details. On **Details**, **Calendar** and **Map** they have **Only details I'm eligible for**, as a deputy does; coordinators and admins do not.

## Giving and removing the role

Coordinators and admins give and remove the role. Assistant coordinators cannot.

1. Open **Management**, then **Users**, and open the person.
2. Choose **Edit account**, set **Role** to **Assistant coordinator** and choose **Save account**. To remove the role, set **Role** back to **Personnel**.

   ![Edit account with the Role choice](../images/coordinator-admin/42-assistant-coordinators-2-desktop.webp)

3. To invite someone straight in, choose **Invite user** and set **Role** to **Assistant coordinator**. Only a coordinator or admin sees the **Role** choice; an assistant coordinator can invite only deputies.

A deputy who becomes an assistant coordinator keeps any open shift or date of hire request. See [Users and ranks](24-users-and-ranks.md).

If you made a vendor manager an assistant coordinator, the link to their vendors stays stored but does nothing, because they can already manage every vendor. It works again if they go back to being a deputy. See [Vendor managers](34-vendor-managers.md).

## Other things that follow the role

- **Sign-in codes**: **System**, **Security** has its own **Assistant coordinators** switch. See [Email server and security](31-email-server-and-security.md).
- **Training mode**: they practice as personnel, an assistant coordinator or a vendor. They cannot reset training or open its **Outbox**. See [Training mode](28-training-mode.md).
- **Alerts**: **Management**, **Notifications** has an **Assistant coordinators** column. Each assistant coordinator chooses Email and Push for each alert that offers a choice on **Profile**, **Alerts**. See [Agency notification settings](26-agency-notification-settings.md).
- **Messages**: a deputy's message to **Coordinators** reaches assistant coordinators too. See [Messages](33-messages.md).
