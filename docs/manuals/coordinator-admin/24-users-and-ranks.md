# Users and ranks

## Users

1. Open **Management**, then **Users**. Tabs show **Active**, **Suspended** and **Turned off** accounts. On a desktop the list is a table; on a phone each person is a card. Each shows:
   - the name and email, the role and rank, and the special flags
   - **Mailing address**: **On file**, **Incomplete** (no street, city, state or ZIP code) or **Missing**. It prints on their invoices.
   - **W-9**: **Current**, **Pending review**, **Expiring** (a W-9 request is due within 30 days), **Expired** (a request's due date passed without a new approved W-9) or **Missing**
   - **Sign-in**: **Invited** (never signed in), **Active** or **Locked out**, and the last sign-in date
2. Choose a column heading to sort by it; choose it again to reverse the order. Open **Filters** to show only a role, a rank, people who have or lack a special flag, or an address, W-9 or sign-in status, and choose **Apply filters**. The filters stay in the page address, so you can share the link. Tick **Remember my filters** to see them again next time. **Reset** clears them. The search box finds a name or email.

   ![Users](../images/coordinator-admin/24-users-and-ranks-1-desktop.webp)

3. Choose **Invite user**. Enter the name, email, phone, **Role** (Personnel, Assistant coordinator, Coordinator or Admin (admins only); assistant coordinators see no choice and invite only personnel), **Rank** and **Badge number**. Once the agency has shift teams, coordinators and admins can also pick their **Team** and **Shift time**, or leave both on None and set them later. Once the agency's address is set, tick **Use the agency address** to start their mailing address as the agency's; left unchecked, it starts blank. They can change it on their Profile unless **Deputies can change their own mailing address** is off (see below), and a later change to the agency's address does not change theirs. While that setting is off, the box starts ticked. Choose **Send invite**. The link to set a password works for 7 days, and stops working once they set a password another way, such as with a reset link. Someone who already has a password gets no invite; send a password reset instead.
4. Open a person to edit them, add or fix their **Mailing address** (the same address field as their own Profile), put them on a **Shift** (coordinators and admins; see [Shift teams and sign-up requests](39-shift-teams-and-sign-up-requests.md)), set or correct their **Date of hire** (see below), grant **Special flags** (such as Incident Commander), choose the vendors a deputy manages (see [Vendor managers](34-vendor-managers.md)), review or upload their **W-9** (see [W-9 review and requests](32-w9-review-and-requests.md)), **Change email** (see below), **Resend invite**, suspend them, or **Deactivate user**. Only admins can change admin accounts. Assistant coordinators can change only deputy and assistant coordinator accounts, and never a role. Nothing is deleted; history stays. See [Assistant coordinators](42-assistant-coordinators.md).
5. Under **Access**, **Reset password** emails them the usual link to choose a new password. A new link ends any earlier one they have not used. You never see or set their password. It is not sent to a turned-off account, and only admins can send it to an admin. **Sign them out everywhere** ends their sessions on every device, forgets their trusted devices and ends any sign-in code already emailed, so their next sign-in needs a new code when their role requires sign-in codes. Both ask first and go in the audit log.

## Changing a sign-in email

Coordinators and admins can change the email someone signs in with, for example when it was misspelled on the invite. It is offered only on an active account, not a turned-off one. Only admins change an admin's email. Assistant coordinators cannot, and nobody changes their own: ask another coordinator or an admin.

1. Open the person and choose **Change email**.
2. Enter the **New email**. It must not belong to another account. For someone who never set a password, **Send a new invite** starts ticked. Choose **Continue**.
3. Check the addresses and what will happen, then choose **Change email**, or **Back**.

   ![Change email, the check before it is saved](../images/coordinator-admin/24-users-and-ranks-5-desktop.webp)

The change takes effect at once. The person is signed out everywhere, push alerts stop on every device, no device stays trusted, and every invite and password reset link already sent stops working. Someone with a password keeps it and signs in with the new address; the old and the new address both get "Your Signal 90 sign-in email changed". Someone who never set a password gets a new invite at the new address, unless you untick **Send a new invite**. The change goes in the audit log as **Sign-in email changed**, with the old and the new address. A vendor login's email is changed on the vendor's page (see [Vendors and payment holds](16-vendors-and-payment-holds.md)).

## Billing for someone

Staff can bill a worked detail for a deputy who cannot get to Signal 90, such as someone on leave. Coordinators, admins and assistant coordinators can do it, but never for their own detail: bill that from **Billing**.

1. Choose **Bill for them** beside the detail in one of these places:
   - the person's page, under **Not billed yet**, which lists their details that ended and have no invoice;
   - the detail's **Manage this detail**, beside the person under **Sign-up history, oldest first**;
   - **Payments**, in the **Not billed yet** list (see [Payments and payment issues](20-payment-responsibility-and-issues.md)).

   ![Not billed yet on a person's page](../images/coordinator-admin/24-users-and-ranks-6-desktop.webp)

2. The form reads **Bill for** and the person's name. Enter the hours they worked. Changed hours need a reason, as for a deputy, and the person needs a mailing address on file. If the vendor paid them at the detail, tick **(name) was paid at the detail** and enter the **Method** and any **Check or reference number**. The invoice is created paid and closed, and the paid copy goes to the vendor as the vendor's schedule says. Your agency's review setting does not hold it, since you entered it; times past the schedule, times that overlap another detail and a re-bill still go to review. Your own detail is not billed this way: bill it from **Billing** like any deputy.
3. Choose **Send invoice** (or **Submit for review**). The link under the result takes you back where you came from, such as **Back to payments**.

The person gets an alert, "A coordinator billed #(detail number) for you", with a link to the invoice. It says who billed the invoice and its amount. When you recorded the payment, it says instead "A coordinator billed #(detail number) for you and recorded that you were paid at the detail." The invoice's timeline shows **Billed by a coordinator** with your name and theirs, and notes when you recorded the payment; vendors do not see that line.

## Date of hire

A person's page shows their **Date of hire** and their years of service, counted in full years from it. When the agency opens details earlier by years of service, it uses this date (see [Settings](25-settings.md)). Vendor accounts have none.

1. A deputy enters their own date once, on Profile. It waits on **To-do** under **Date of hire to approve** until you **Approve** or **Deny** it. The person's page shows the date they entered with a link to answer it.
2. Once a date is set, the deputy can no longer change it. To set or correct it, choose **Set date of hire** or **Correct date of hire** on their page, enter the date and choose **Save date of hire**. Leave it blank to clear it. Saving ends any date the deputy has waiting, and they are told.
3. Coordinators and admins set their own date the same way on their own page; they do not send it for approval. An assistant coordinator is treated as a deputy here: they enter their date on Profile and it waits for approval. Only admins change an admin's date.

Every change is kept in the audit log as **Date of hire changed**. No date, or one still waiting for approval, counts as 0 years of service.

## Changing many people at once

1. Tick the box beside each person, **Select all on this page**, or **Select all (number) matching** to take everyone the filters show. For example, filter **W-9** to **Missing**, then select them.
2. Choose **Change selected** and pick the change: **Add a special flag**, **Remove a special flag**, **Change rank**, **Change role** and **Set shift** (neither shown to assistant coordinators), **Send a password reset email** or **Resend the invite** (for Invited people only). A rank or role change needs a **Reason**.
3. Choose **Review change**. The list shows who will change and how, and who is skipped and why, such as "Already has Motors." or "You cannot change your own role." For **Set shift**, it also lists each person's upcoming sign-ups the new shift would block, with links (see [Shift teams and sign-up requests](39-shift-teams-and-sign-up-requests.md)).
4. Choose **Change (number) people**. Each person is changed on their own, so one refusal never undoes the others. The result lists who changed and who was skipped. Each change has its own entry in the audit log, all tied to one bulk change.

   ![Bulk change](../images/coordinator-admin/24-users-and-ranks-4-desktop.webp)

Only admins change anyone to or from admin, only coordinators and admins give or remove the assistant coordinator role, nobody changes their own role, and the last active admin stays an admin. An assistant coordinator can bulk change the rank and flags of deputies and other assistant coordinators, never their own. Setting a shift needs a coordinator or admin.

## Special flags

1. Open **Management**, then **Special flags**. **Flags** lists each flag with how many people hold it.
2. To add one, enter the **Flag name** under **Add a flag** and choose **Add flag**.
3. Open a flag to see **People who hold it**. Under **Grant this flag**, pick the **Person** and choose **Grant flag**. **Revoke** beside a person takes it away. Only admins change an admin's flags; coordinators see **Admin account** there. Assistant coordinators grant flags to deputies and other assistant coordinators, never to themselves, and cannot add or remove flag types. They see **Coordinator or admin account** beside a coordinator or admin.

Deputies can ask for a flag on their **Profile**. Each request shows under **Flag requests** on **To-do**, and **Special flags** shows how many wait. Choose **Grant**, or **Deny** with an optional **Reason** that the deputy sees on their Profile, then **Deny request**. On **Special flags** the buttons are **Approve** and **Deny**, and a **Reason for denying** is required there.

## Access review

Once a year (Management, **Access review**; coordinators and admins only) you confirm that every account still needs its access. Each row shows the role, rank and special flags, so you check access and credentials together.

The review starts on its own on the **Review date** under **Review schedule**. The date must be a day its month has. If you choose 02-29, the review starts on Feb 28 in years without a Feb 29.

1. Use the filters to show one role, rank or special flag (for example everyone with K9), or by **Last sign-in**, and choose **Show**.
2. Decide each account: **Keep** confirms the role, rank and flags as shown. **Needs change** opens the role, rank and flags in place; change them, give a **Reason** and choose **Save change**. The same rules as on the Users list apply, and the decision is recorded as **Changed**. **Turn off** uses the departure flow below.
3. To keep many at once, tick them (or **Select all shown**) and choose **Keep selected**, or choose **Keep all remaining**. The confirm step gives the count and leaves out accounts that never signed in, have not signed in for 90 days or more, and admin accounts (unless you are an admin). Tick any of those to keep them anyway, then choose **Keep (number) accounts**. Each account gets its own decision in the report and the audit log.

The review report lists every account with its role, rank and flags as confirmed, and every change made during the review with the before and after.

## When someone leaves

1. On the person's page, under **Access**, choose **Deactivate user**.
2. Enter their **Last day** (today or earlier) and a **Reason**. The reason is for staff only and goes in the audit log. Choose **Review checklist**. Nothing changes yet.
3. The checklist shows:
   - **Upcoming sign-ups**: every detail after the last day, not yet started, that they are signed up for, a backup on, or waiting on a shorter shift. These are removed. A detail they already worked or are working now stays, even after a backdated last day. A backup is offered each spot in turn, or the spot reopens under the normal rules. Vendors and other deputies are never told why, and the person gets no alert.
   - **Past details not billed**: work that is ready to bill and has no invoice, late-cancel pay included. These stay listed for staff.
   - **Unpaid invoices**: invoices not yet paid or closed, with the status and amount. They stay open, because the vendor still owes the person.

   ![Departure checklist](../images/coordinator-admin/24-users-and-ranks-3-desktop.webp)

4. Choose **Turn off account**. An admin with API keys sees the keys that will stop working and must tick the box first. You cannot turn off your own account or the last active admin.

Turning the account off signs the person out everywhere, forgets their trusted devices, ends their calendar feeds and API keys, and cancels any password reset link already emailed. **Forgot password** sends them nothing while the account is off.

After that, the person's page reads "Deactivated on (date) by (name): (reason). Last day (date)." and lists what is left:

- **Not billed yet**: choose **Bill for them** to bill the detail on their behalf (see [Billing for someone](#billing-for-someone)), or **Write off** with a reason. If they were paid at the detail, record it on the same form. The same list is on the **To-do** page under **Left the agency: not billed**.
- **Unpaid invoices**: open one to follow the payment as usual.

In the personnel activity report, a sign-up removed this way shows under **Left the agency**. It is not a removal by a coordinator and not a cancellation.

The annual access review's **Turn off** decision uses the same flow: it asks for the last day, and the reason is "Access review".

## Reactivating

On a turned-off person's page, choose **Reactivate**, enter a reason and choose **Reactivate account**. Old sign-ups are not restored. Calendar feeds and API keys stay revoked, so the person makes new ones. They sign in with their password, or with **Forgot password** if they no longer have it.

## Ranks

The starting ranks are only defaults. Rename, add and arrange them to match your agency. Assistant coordinators do not see **Ranks**; they only choose a rank for a person.

1. Open **Management**, then **Ranks**. The **Ladder** runs highest first: place 1 is the highest rank. A higher rank can fill a lower rank's spot.
2. Use **Higher** and **Lower** to move a rank up or down the ladder, and **Rename** to change its name in place.
3. **Outside the ladder** lists ranks that fill only their own spots, such as Dispatcher. No other rank fills theirs. Choose **Outside the ladder** on a ladder rank to move it there, or **Into the ladder** on a rank outside it and pick its place.
4. To add a rank, enter its name under **Add a rank**, choose **Where** (a place in the ladder, or **Outside the ladder**) and choose **Add rank**.
5. Moving, adding or taking a rank out of the ladder can change who may fill each position type. When it does, the page lists each change first, for example "Deputy Sheriff spots: CSO can now fill them. This applies to 4 upcoming details already posted." Choose **Make the change** or **Cancel**. People already signed up keep their spots, and a detail with its own rank choices is not changed.

   ![Ranks](../images/coordinator-admin/24-users-and-ranks-2-desktop.webp)

### Delete and turn off

Records are never deleted, so **Delete** is only for a rank added by mistake. It shows only on a rank nothing has used: nobody holds or has held it, and no position type, setting, saved report or past record refers to it.

A rank that has been used shows **Turn off** instead, with the reason, such as "Used by 3 people" or "Used in past records". A rank someone holds cannot be turned off until everyone on it moves to another rank. A turned-off rank can be turned back on.

Position types work the same way under **Management**, **Position types**: **Edit** renames one or changes who fills it, **Add position type** adds one, **Turn off** takes it off new details, and **Delete** shows only for a type no detail or record has used.

Every change is kept in the audit log. Supervisory and special roles are special flags, not ranks.

## Mailing addresses set by the agency

Your agency can keep every mailing address at the agency's own address, set only by admins and coordinators:

1. **Management**, **Agency profile**: turn off **Deputies can change their own mailing address**. Deputies then see their address on Profile but cannot change it. Admins, coordinators and assistant coordinators still change one person's address on their page under **Users**, except an assistant coordinator's own.
2. **Management**, **Users**: choose **Set deputies, assistant coordinators and coordinators to the agency address**. An admin sees **Set deputies, assistant coordinators, coordinators and admins to the agency address**, and an assistant coordinator sees **Set deputies and assistant coordinators to the agency address**. The confirmation says how many addresses will change and how many are deputies, assistant coordinators, coordinators and admins. Choose **Set addresses**.
   - It covers every active deputy, assistant coordinator and coordinator account, suspended ones included, and admin accounts when an admin chooses it. A coordinator's press leaves admin accounts alone. An assistant coordinator's press leaves coordinator and admin accounts alone. While deputies cannot change their own address, it also leaves out the assistant coordinator's own account: a coordinator or admin changes that address. Vendors and deactivated accounts are never changed.
   - Addresses set by hand are replaced. Use it again any time, for example after the agency's address changes or after someone's address was changed by hand.
   - Each change is kept in the audit log.

Turning the setting back on lets deputies change their own address again; nothing else changes.
