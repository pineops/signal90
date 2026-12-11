# W-9 review and requests

W-9s hold Social Security numbers. Every W-9 is stored encrypted, and every time anyone opens one, approves one or rejects one, it is recorded in the audit log.

## Choosing how W-9s are kept

**Management**, **W-9s** opens with three choices under **W-9s**. Pick one and choose **Save choice**. Until you save, the page says "Not saved yet." The same choice is under **Management**, **Reminders and locks**, **Use W-9s**, which is the on or off part of it.

- **Off**: W-9s are hidden everywhere. Stored W-9s are kept.
- **Uploaded in Signal 90**: deputies upload their W-9 on Profile and a coordinator reviews it. They need an approved W-9 to sign up. An invoice can then email a deputy's W-9 to the vendor, which puts their Social Security or tax ID number in the vendor's mailbox, outside Signal 90's encryption, where it cannot be recalled.
- **Kept outside Signal 90**: deputies send their W-9 to an address you choose and a coordinator records it as received. They need one on file to sign up. Kept outside Signal 90 never emails a W-9.

**Off** and **Uploaded in Signal 90** save only the choice. **Kept outside Signal 90** also needs the address.

1. Under **Where people send their W-9**, enter the email address. Requests and invoice emails name it.
2. Choose **Save address** to save the address alone, or pick **Kept outside Signal 90** and choose **Save choice** to switch. Without an address, switching is refused with "Enter the email address where people send their W-9."
3. If the agency edited the **W-9 not approved**, **New W-9 requested** or **New W-9 due soon** emails (under **Reminders and locks**, **Email messages**, marked **Changed**), open each and check it matches the new choice, for example that it no longer says to upload on Profile once W-9s are kept outside. Edit it, or choose **Reset to default**.

The sections below describe uploaded W-9s unless they say otherwise. [Kept outside Signal 90](#w-9s-kept-outside-signal-90) says what changes.

### While W-9s are off

- Nobody needs a W-9 to sign up.
- W-9 cards, columns, filters, To-do items, reminders and requests are hidden. The **W-9s** link leaves Management, and the W-9s page says "This agency does not use W-9s."
- Bills, invoice approval and batch sends offer no W-9, and no invoice email carries one.
- No W-9 alerts go out, and **Management**, **Notifications** hides the W-9 alert rows. Their switches are kept.

Stored W-9s are kept. Turning W-9s back on brings everything back as it was: anyone without an approved W-9 is locked out of sign-ups again at once, and so is anyone whose renewal fell due while W-9s were off. Send a new request with a later due date if they need time.

## Reviewing a W-9

Every new W-9 starts as **Pending review**, whether the person uploaded it in **Profile** or staff uploaded it for them. Until a W-9 is approved, it is never attached to an invoice and it does not count for sign-ups.

1. Open **To-do**. **W-9 to review** lists each W-9 waiting, oldest first. Choose **Review**.

   ![W-9 to review on the To-do page](../images/coordinator-admin/32-w9-review-and-requests-1-desktop.webp)

2. The person's page opens at the **W-9** card, across the full width of the page. The form is drawn on the left, with **Approve** and **Reject** beside it (below it on a phone). Scroll the form to read every page. **Open in new tab** shows it on a page of its own; **Download** saves a copy. Every view and download is logged under your name. Viewing does not save the form on your device: the browser is told not to keep a copy. A downloaded copy is a file on your device, so keeping it safe and deleting it when you are done is up to you.
3. Choose **Approve** or **Reject**.
   - **Approve**: check the **Signature date** against the signature line. It starts as the day the W-9 was uploaded; change it if the form shows another date. It cannot be in the future. Choose **Approve W-9**.
   - **Reject**: enter a **Reason**, such as "Line 2 missing" or "Not signed". Choose **Reject W-9**. The person sees the reason with a link to upload again, or, while W-9s are kept outside Signal 90, the address to send a new one to.

   ![Reviewing a W-9 on the person's page](../images/coordinator-admin/32-w9-review-and-requests-2-desktop.webp)

The person gets an alert either way, in the app and by email or push as your notification settings allow. W-9 alerts never go to vendors.

Earlier W-9s stay in the person's history under **Earlier W-9s**, with their status and dates. Choose **View this W-9** to draw one below its line, or **Open in new tab**. On an approved W-9, **View W-9** does the same. A screen reader reads the text of a W-9 shown in the page, and you can select and copy it; a scanned W-9 has no text to read.

## Uploading a W-9 for someone

On the person's page (**Management**, **Users**, the person), under the **W-9** card, use **Upload a W-9 for** the person. It must be a PDF. It is stored the same way as one they upload, and it starts as **Pending review**.

## The W-9 sign-up lock

Without an approved W-9, a person cannot sign up for details. Like the billing lock, it locks sign-ups only: they can still sign in, see details, bill work they did and be paid. Their detail page shows the rule, for example "Your W-9 needs to be approved before you can sign up".

You can still assign them to a detail. The W-9 rule shows as a problem, and an override needs a reason, as with any other rule.

W-9s that were on file when review began were approved automatically, with the signature date unknown, so nobody was locked by the update. You can ask for new ones at any time.

## Asking for a new W-9

1. Open **Management**, then **W-9s**.
2. Under **Ask for a new W-9**, choose who: **Everyone**, **A rank**, **A special flag** or **One person**.
3. Choose the **Due date** and, if you like, a **Note** such as "New IRS revision". Choose **Send request**.

   ![Asking for a new W-9](../images/coordinator-admin/32-w9-review-and-requests-3-desktop.webp)

Each person asked gets an alert with the due date, and reminders a week before and the day before. After the due date, anyone asked who does not have a W-9 uploaded after the request and approved is sign-up locked, with the message "A new W-9 was due" and the date. Their old W-9 stays in their history.

**Requests** lists each request with its counts: **Done**, **Pending review**, **Rejected** and **Missing**. Open one to see each person.

## Vendors that need a W-9 signed this year

Some vendors only accept a W-9 signed in the current calendar year. Open the vendor and turn on **Requires a W-9 signed this year**.

- Invoices to that vendor attach a W-9 only when the payee's approved W-9 was signed this calendar year. Otherwise the invoice goes without it.
- The vendor page lists payees with open invoices to the vendor whose W-9 is older, and the invoice page shows a note.
- Deputies see a note when they bill that vendor.
- Billing is never blocked: this only decides whether the W-9 goes with the invoice.

## W-9s kept outside Signal 90

With **Kept outside Signal 90**, Signal 90 takes no new W-9 files. Files uploaded before the switch stay stored until you delete them (see **Download, then delete stored W-9s** below). The W-9s page says "W-9s are kept outside Signal 90. Each W-9 recorded as received, and each record removed, is kept in the audit log."

Deputies see "Send your W-9 to" the address you set on their **W-9** card. Uploads are turned off for everyone, including staff. Their requests, the due date reminders and the sign-up lock work as before, with "Send it to" the address in place of "Upload it".

### Recording a W-9 as received

For one person:

1. Open **Management**, **Users**, the person, and find the **W-9** card.
2. Under **W-9 received**, enter the **Signed date**, the date on the signature line. It starts as today and cannot be later.
3. Choose **Save**. It counts as on file at once and the person is told. The page says "W-9 recorded as received. They were told."

If the person has an upload from before the switch still waiting for review, recording a W-9 as received replaces it: the upload leaves **W-9 to review** and To-do and can no longer be approved or rejected. Its file stays stored until you delete the stored W-9 files. Review the upload first if you want it decided.

For a request:

1. Open **Management**, **W-9s** and open the request.
2. Tick **Received** beside each person whose W-9 arrived. People already on file show **On file** and have no box.
3. Set one **Signed date** for everyone ticked and choose **Record received**. The page says how many were recorded, for example "2 W-9s recorded as received. They were told." If everyone ticked was already on file it says "Nothing recorded: everyone ticked is already on file."

### Removing a mistaken record

1. On the person's **W-9** card, choose **Remove record**. A record on file under **Earlier W-9s** (a later one was removed) has its own **Remove record**.
2. Enter a **Reason**. The person sees it. Choose **Remove record** again, or **Cancel**.
3. The page says "W-9 record removed. They were told why."

You can remove a record while W-9s are kept outside Signal 90 or uploaded in Signal 90. While W-9s are off, the W-9 card is not shown. If another W-9 still counts (an earlier record, or a newer approved upload), the person can still sign up, unless a requested new W-9 is overdue, and they are told an earlier W-9 is still on file. If a newer upload waits for review, approving it lets them sign up, unless the upload was made before a renewal request that is now overdue. In that case, they stay locked until a new W-9 is recorded after that request, or uploaded after it and approved. Otherwise they cannot sign up until a new W-9 counts, and they are told the step for the mode: while W-9s are kept outside, they send it to the address and a coordinator records it as received; while uploaded, they upload it on Profile and a coordinator approves it.

### Invoices without W-9s

No W-9 file is attached to an invoice, a batch or a quote. **Attach W-9s for every deputy in this batch** and **Include W-9s** are not offered, and no invoice email carries a W-9.

Instead, invoice emails say the payee's W-9 is on file when they have a W-9 on file, and name the address, for example "The payee's W-9 is on file with the agency. Request a copy from" the address. A batch email says "W-9s for" the names "are on file with the agency." This is true for every vendor, including a vendor that needs a W-9 signed this year.

For a vendor that needs a W-9 signed this year, staff billing on a deputy's behalf see "Record a newer one as received to fix this." Deputies do not see that notice, because they cannot record one.

"On file with the agency" is said for every W-9 that counts: one recorded as received, and one uploaded before the switch, whether its file is still stored or was deleted. Deleting stored W-9 files waits for a finished download, so keep that zip: it is the agency's copy of those W-9s.

Whether a W-9 goes with an invoice is decided when each email is built, not when the invoice was approved. An invoice approved with **Attach W-9** before the switch, and sent after it, goes without the W-9 and with the line above. An email already being built at the moment the switch is saved may still carry the W-9.

### Download, then delete stored W-9s

W-9 files uploaded before the switch stay stored. When any are left, **Stored W-9 files** on the W-9s page says how many. The W-9 records stay on file.

1. Choose **Download all W-9s**. You get one zip with a PDF per W-9, named for the person and the signed date. Let the download finish, then open the zip and check it. Every file downloaded is kept in the audit log, and so is each download that reaches the end of the zip.
2. Choose **Delete stored W-9 files** and read the confirmation. Tick **I opened the downloaded zip and it holds the W-9 files.** (Signal 90 can tell the download reached the end of the zip, not that your computer saved it), then choose **Delete W-9 files**. The files cannot be brought back, so keep the zip safe. Choose **Cancel** to keep them.

Deleting waits for a finished download. Until a download that reached the end of the zip holds every stored file, **Stored W-9 files** says how many are not in a finished download yet, and deleting is refused with "Download all W-9s first and let the download finish." A download that stopped part way does not count. Neither does one for a file stored after that download began, so download again. A finished download by any coordinator or admin counts.

If a stored file is missing from the server's storage (for example after the database was restored from an older backup), the zip leaves it out and ends with **Missing W-9 files.txt**, which names each one. A file named there counts as downloaded, so deleting can go ahead. If none of the stored files is found, the storage settings are probably wrong (the S3 bucket or endpoint, or the files folder), so that download does not count: **Stored W-9 files** says "The last Download all W-9s found none of the stored files in storage, so it does not count." Ask your administrator to check the storage settings, then download again.

If a download keeps stopping part way, a file could not be read for another reason. Deleting stays refused. Ask your administrator to check the web container's log and `FILE_MASTER_KEY` (self-hosting guide, section 8).

Deleting is blocked while anyone's current W-9 upload is waiting for review, whether or not they are still active. Approve or reject each one first, so no pending W-9 loses its file before someone decides. **Stored W-9 files** lists them under **Waiting for review before the files can be deleted**, each with a **Review W-9** link to the person's account. An upload a newer one replaced does not block, and is deleted with the rest.

Opening a W-9 whose file was deleted says "This W-9's file was deleted." Its record, status and signed date remain. The page says "Deleted 3 W-9 files." when done. A file that could not be removed from storage yet is tried again: Signal 90 keeps trying, at least once a day. Until every one is removed, **Stored W-9 files** stays on the page and says how many deleted files are still waiting, even if the page was closed during the delete. When the section is gone, every file is removed.

### Switching back to Uploaded in Signal 90

W-9s recorded as received, and W-9s whose file was deleted, still count for sign-ups. Signal 90 has no copy of them, so none can go with an invoice: **No W-9 that can go** names those deputies, and the **Attach** boxes cannot be ticked for them. Deputies are told to upload a new W-9 to attach one.
