# Settings

The agency's rules are settings, so changing one needs no programmer. Every change is kept in the audit log.

1. Open **Management**. The sections are:
   - **People**: **Users**, **Ranks**, **Special flags**, **W-9s** (while the agency uses W-9s) and **Access review**.
   - **Sign-up rules**: **Seasons and caps**, **Release** (the monthly release day and time, and earlier sign-up by years of service), **Sign-up** (with **Hold or release by date** at the top; see [Hold and Release](10-hold-and-release.md)), **Vendor limits** and **Ops plan review**.
   - **Billing**: **Billing and invoices** and **Reminders and locks**.
   - **Lists**: **Position types**, **Shift teams**, **Job types**, **Vendor types** (an empty list starts with ten, such as School, Church and Business; change them to fit), **Payment methods** and **Note presets**.
   - **Agency**: **Agency profile**, **Notifications**, **Map**, **What's new** and **Audit log**.
   - **System** (admins only): **Email**, **Security**, **Blocked addresses**, **API access** and **Accessibility reports**. See [Accessibility reports](41-accessibility-reports.md).

   Assistant coordinators do not see these settings pages. Their **Management** page has one section, **People and records**: **Users**, **Special flags**, **W-9s** (while the agency uses W-9s), **Note presets** and **Ops plans**. If they open a settings page from a link, it reads "Coordinators and admins only".

   ![Management](../images/coordinator-admin/25-settings-1-desktop.webp)

2. Open a section, change the values and save. Each field says what it does.
3. **Seasons and caps** sets the hour caps: a rolling cap (any 24 hours by default; set under **Sign-up**, **Rolling cap window (hours)**), the week and the month, per season. Seasons cannot overlap.

   ![Seasons and caps](../images/coordinator-admin/25-settings-2-desktop.webp)

## Earlier sign-up by years of service

**Management**, **Release**, **Open details earlier by years of service** (off by default) lets people with more years of service sign up before the release time. Years of service are full years from the person's approved date of hire, counted on the release date. No date of hire, or one still waiting for approval, counts as 0 years.

Under **Years of service and how early details open**, each range reads "From ___ years: ___ minutes before the release time". The first range always starts at 0 years. The starting list, with a release at 4:00 PM:

| Years of service | Minutes early | Opens at |
|------------------|---------------|----------|
| 0 to 3           | 0             | 4:00 PM  |
| 4 to 9           | 10            | 3:50 PM  |
| 10 and up        | 30            | 3:30 PM  |

- Choose **Add a range** for another row, or **Remove** to drop one. Up to 10 ranges.
- Below the ranges, the page shows when each one opens at the release time entered above, such as "4 to 9 years open at 3:50 PM".
- A list that cannot work is refused, with the reason beside the row: years must be whole numbers that go up from one range to the next, and minutes early must be whole minutes from 0 to 1440 that never go down as years go up.
- Each person sees their own time, such as "Opens for you Feb 15, 2035 at 3:50 PM", on the detail and in their lists. A watched detail alerts each person at their own time.
- Staff screens, such as **Manage this detail**, keep showing the agency release time. **Release now** opens a detail for everyone at once, as before.

Set dates of hire on each person's page; see [Users and ranks](24-users-and-ranks.md).

## W-9s and shifts

- **Reminders and locks**, **Use W-9s** (on by default): off means nobody needs a W-9 to sign up and W-9s are hidden everywhere. Stored W-9s are kept. **Management**, **W-9s** has the full choice: **Off**, **Uploaded in Signal 90** or **Kept outside Signal 90**, with the address where people send their W-9. See [W-9 review and requests](32-w9-review-and-requests.md).
- **Billing and invoices**, **Note on invoices that the payee's W-9 address may differ** (off by default): while W-9s are in use, invoices and the vendor's invoice page say under **Pay to**: "The mailing address shown may differ from the address on the payee's Form W-9. Please refer to the W-9 on file for the payee's address of record." Useful when mailing addresses are set to the agency's.
- **Agency profile**, **Deputies can change their own mailing address** (on by default): off means only admins and coordinators set mailing addresses. See [Users and ranks](24-users-and-ranks.md).
- **Reminders and locks**, **Billing reminder** (every day by default): how often each person gets one reminder listing their details to bill and the payments the vendor reported that are past their time to confirm. It goes out whether or not the locks are on.
- **Sign-up**, **Require a shift to sign up** (off by default): on means everyone who signs up needs a shift team and shift time. The built-in **Flexible** team or time counts as a shift. See [Shift teams and sign-up requests](39-shift-teams-and-sign-up-requests.md).

## Backup turns and given-away spots

**Management**, **Sign-up**, **When a spot opens to backups** sets how long each backup has to claim a spot, by how far away the detail is when their turn starts. Each range reads "Spot opens at least ___ hours before: backup gets ___". The last range, **Less than that**, covers the time left before the start. The starting list is:

| Spot opens at least | Backup gets             |
|---------------------|-------------------------|
| 168 hours before    | 8 hours                 |
| 72 hours before     | 3 hours                 |
| 24 hours before     | 2 hours                 |
| 12 hours before     | 1 hour                  |
| Less than that      | First come, first served|

- Choose **Add a range** for another row, or **Remove** to drop one. Pick a length, **Other (minutes)** to type one, or **First come, first served** to open the spot to anyone eligible.
- Each new turn is timed when it starts, so turns get shorter as the detail gets closer. A turn keeps its length past a range line, but it ends early when first come begins or the detail starts.
- A list that cannot work is refused, with the reason beside the row: a turn longer than its range allows (for example 25 hours in a range under 24 hours), two ranges starting at the same hour, a turn under 5 minutes or over 7 days, more than 10 ranges, turns closer to the start than a first-come range, or a range that gives more time than the range farther from the start (turns stay the same or get shorter as the detail gets closer).

**When someone signs up while a spot is being given away** chooses what a new sign-up does on a detail with empty spots and a deputy giving theirs away:

- **Fill empty spots first** (the default): the new person takes an empty spot. The given-away spot is taken over only once every other spot is full.
- **Take over the given-away spot first**: the new person replaces the deputy giving their spot away at once, and the empty spots stay open. With several, the oldest offer goes first.

A coordinator's **Assign someone** always fills an empty spot; use **Assign a replacement** on an offered row to replace that deputy.

## Vendor limits

**Management**, **Vendor limits** sets what vendors may request, change and see:

| Setting                                           | Default                                 |
|---------------------------------------------------|-----------------------------------------|
| **Minimum notice for a request (hours)**          | 72                                      |
| **No vendor changes within (hours of the start)** | 24                                      |
| **Vendor changes after someone signs up**         | **None** (or **Adding positions only**) |
| **Vendors can cancel until (hours before)**       | 24                                      |
| **Vendors can set the rate**                      | Off                                     |
| **Vendors see who is assigned**                   | On                                      |

Choose **Save vendor limits**.

Turning off **Vendors can set the rate** does not change requests already sent: a rate a vendor gave stays on its request, and the request's **Vendor request** card shows it. From then on the request form tells vendors that the agency sets the hourly rate, and a request a vendor sends with a rate is refused with that message. A rate a coordinator enters on a vendor request is kept.

## Map provider

**Management**, **Map** chooses the map provider for maps and address checks together: **OpenStreetMap** (the default, free, no key) or **Google** (Street, Satellite and Hybrid maps, Google address checks and suggestions as people type). Only admins can change it; coordinators see which one is in use.

1. Choose **Google** and enter the **Browser key** and, if you have one, the **Server key**. Your IT staff make them in Google's console; see the operations guide, "Google Maps".
2. Choose **Save map provider**. The keys are stored encrypted, and the page only says whether each is set. Leave a key blank to keep it.

   ![Map provider](../images/coordinator-admin/25-settings-4-desktop.webp)

If Google cannot be used (no browser key, a key Google refuses, or a key saved before the server's encryption key changed), maps and address checks go back to OpenStreetMap. Coordinators and admins see a note saying why, on this page and above each map; nobody else sees it, and saving is never affected. The change is kept in the audit log, with keys shown only as set or changed.

With Google, the addresses people check and the maps they open go to Google.

Under **Map tiles**, admins set the **Tile address** OpenStreetMap maps load (an https address with {z}, {x} and {y} in it) and the **Attribution**, the credit shown on every map. The attribution always shows as plain text. Coordinators see both but cannot change them.

## Detail reminders

**Management**, **Reminders and locks**, **Remind assigned people before a detail starts** sets when the people on a detail are reminded: any of 72, 48, 24 and 2 hours before the start (72 and 24 by default). Clear every box for no reminders. Each reminder goes by email and push, following the agency's switches for **Detail reminder** under **Notifications** and each person's own choices, and always to the in-app inbox.

- The email has the detail number and title, the vendor, the date and time, the location with an **Open in Maps** link, the person's position and pay, the description, the reminder note, the officer safety notes, the site contact and a link to the detail.
- It goes to everyone on the detail when the reminder time comes, a deputy who has offered their spot included. Backups do not get it. Someone assigned after a reminder went out gets only the later ones.
- If the detail's time changes, the reminders still to come move with it. Canceled and held details get none.
- A confidential detail's email and push say only "Reminder: you are assigned to a confidential detail on <date> at <time>." The app shows the full reminder.

A detail can use its own times or none, and add a note. See [Creating a detail](02-creating-details.md). The reminder's wording is the **Detail reminder** message under **Email messages** on the same page. See [Email messages](36-email-messages.md). Changes to this setting are kept in the audit log.

![Remind assigned people before a detail starts](../images/coordinator-admin/25-settings-3-desktop.webp)

## Invoice review

**Management**, **Billing and invoices**, **Invoice review** decides which invoices wait for a coordinator:

- **Send every invoice right away**: no invoice waits for review.
- **Review invoices whose hours changed** (the default): only invoices where the deputy changed the worked hours wait. The deputy's button reads **Submit for review** instead of **Send invoice**.
- **Review every invoice**: every invoice waits on To-do under **Invoices to review**.

Whatever this setting says, an invoice always waits for review when:

- it is billed again after a coordinator sent it back;
- its times start earlier or end later than the detail's scheduled times (or its flexible times, when it has them) by more than **Billed time allowed past the schedule (minutes)**, on the same page (60 minutes by default);
- its times overlap another detail the same person has billed as worked.

The reason shows on the invoice's timeline as **Held for review** and in the alert to coordinators.

An invoice that does not wait for review still follows the vendor's settings:

- If the vendor's **Email approved invoices to this vendor** switch is off, it is approved but not sent, and stays hidden from the vendor until someone chooses **Send now**.
- If the vendor's invoices go out in batches (**Send approved invoices**, or the vendor's own **Send this vendor's invoices**), it waits for the next batch on the Send invoices page.
- Otherwise it is emailed to the vendor straight away.

For an invoice that is reviewed, the coordinator decides: **Approve and send** or **Approve, don't send**. The vendor's **Email approved invoices to this vendor** switch only decides which of the two is offered first. If the vendor is batched, **Approve and send** becomes **Approve for the next send**, and the invoice waits for the batch. See [Reviewing invoices](18-invoice-review.md) and [Batches and the Send invoices page](19-sending-invoices.md).

**Agency profile**, **Accessibility contact** is the email address shown on the Accessibility page, where people report a barrier or ask for help. Leave it blank to use the agency's **Email**, or the billing reply-to address when that is blank too.

The agency time zone, under **Agency profile**, is for admins only. See [The agency logo](27-agency-logo.md).

The email server and security settings are for admins only. See [Email server and security](31-email-server-and-security.md).
