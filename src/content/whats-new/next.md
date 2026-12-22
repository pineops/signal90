## Everyone
- **Upload limits.** Deputies and vendor logins can upload a set number of files an hour. If you reach the limit, the message says when to try again. Office staff are not limited.
- **Downloads keep the right name.** A downloaded file always ends in the extension for what it really is, and names with apostrophes, brackets or many characters come through whole.
- **Clearer detail checks.** A detail lasts at most 24 hours and starts between 2000 and 2099. A spot count is 1 to 99, and detail text has the same length limits everywhere as on the forms.
- **Spot rules are set by staff.** Rules on a position (qualifications, rank, shorter shifts) stay as staff set them when a vendor manager or vendor login edits the detail.

## Coordinators
- **Repeat warns about duplicates.** As Copy does, it shows the detail already there, with an "Add to series anyway" choice. A date in the hour the clocks skip in spring is named, so you can remove or change it.
- **Planned shifts are checked.** Shortening a flexible detail, or turning off shorter shifts, flags planned shifts that no longer fit.
- **Only personnel can be assigned to work.** A vendor's login account or an admin account can't be put in a spot, even with an override.
- **Invoice fixes.** Editing an invoice checks the times like billing does, and keeps the billed times when only the rate changes. A bill in the hour the clocks repeat in the fall bills as planned. Sending back a worked invoice on a canceled detail is refused: edit it instead. A written-off invoice's queued email is not sent. Batch sends attach only the W-9s the page confirmed. Billing history counts payments by the date paid.
- **Email tests while email is paused.** The message says the test was kept in the Outbox.

## Admins
- **Settings save only what you changed.** A second open tab no longer undoes another change.
- **Access review date.** A day no month has is refused. February 29 runs on February 28 in other years.
- **Audit exports and prints.** They leave out entries written after they start and never list an entry twice. When choosing entries by hand, choose 4,000 or fewer, or select all matching entries to export them. A print is limited to 4,000 entries: narrow the filters to print more.
- **Opening the Outbox is recorded.** Outside training, it shows in the audit log.
- **Training reset clears its files.** Old training files are removed from storage.
- **A retried update keeps its first backup.** The undo still puts back the state before the first attempt, and a second backup is taken when the update is retried.
- **API changes.** The API description needs sign-in or an API key. Data exports, the tax export, message acknowledgements, W-9 downloads and stored-file downloads refuse requests a browser marks as coming from another site. Printing the audit log needs a write key. The staff billing history CSV has a Payee column. A session used as an API bearer must send the whole signed cookie value.
- **Tighter account security.** Records you may not open answer the same as missing ones, and two sign-in endpoints the app does not use are turned off.
