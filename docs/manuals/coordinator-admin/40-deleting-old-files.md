# Deleting old files

Signal 90 keeps every PDF uploaded to it: documents for deputies, detail contracts, vendor contracts and documents, and ops plans. Once a file is no longer needed, such as a site map after your agency's retention period has passed, a coordinator or admin can delete it from the server to free space. Contracts are the exception: they are kept, and one can be deleted only after it is removed from its detail or vendor (see [Attaching contracts and documents](07-attach-contract.md)). There are no other retention holds in the app: check your agency's records policy before deleting.

W-9s and the agency logo in use are never listed here. W-9s follow their own review and request process (see [W-9 review and requests](32-w9-review-and-requests.md)).

## Finding files

1. Open **Management**, then **Files**.
2. Each file shows its name, type, where it is used (with links to the detail or vendor), when it was **last used**, when it was uploaded and by whom, and its size. The top of the list shows how many files match and their total size.
   - **Last used** is the end of the latest detail the file is on. For a vendor document it is the expiry date, or the upload date when there is none. A file nothing uses any more counts from its upload.
3. Choose a file's name to open it in a new tab and check what it is before deleting. A PDF opens in Signal 90's own viewer, and an image (PNG, JPEG, GIF, WebP) shows in the browser; other files download.
   - An image named like your logo that says **Not used anywhere** is an earlier copy: each logo upload keeps the one before it. The logo in use is never listed.
4. Narrow the list:
   - **Type**: documents for deputies, detail contracts, vendor contracts and documents, ops plans, or files not used anywhere (for example a document or contract removed from its detail).
   - **Last used before**: only files last used before a date.
   - **Sort**: oldest first, or largest first to free the most space.
   - Choose **Show**. **Last used more than 3 years ago** and **Not used anywhere** are one-click shortcuts.

## Deleting files

1. Tick the files to delete, or **Select all shown**.
2. Choose **Delete selected**. The confirmation shows how many files and how much space.
3. Choose **Delete for good**. The files are removed from the server and cannot be brought back.

   When files are kept in an S3 bucket, the message after a delete adds a reminder: a bucket that keeps versions holds older versions, and their space, until its lifecycle rule removes them.

A file on a detail that has not ended yet cannot be ticked. It is marked **On an upcoming detail**. Delete it after the detail. A contract cannot be ticked either, and is marked **Contract, kept**.

## What deleting changes

- The file comes off every detail and vendor that used it. Deputies and vendors no longer see it.
- An ops plan's history keeps its entry, which reads **File deleted** with the date in place of Download.
- Each deleted file is recorded in the audit log under Details, with its name, size, where it was used and who deleted it (see [Audit log, exports and printed records](37-audit-log.md)).

## Upload limit

To keep one account from filling the server, deputies (vendor managers included) and vendor logins can upload up to 30 files an hour, every kind together: W-9s, ops plans, documents for deputies and contracts. A further upload is refused with a message saying when they can try again. The deputy and vendor manuals say only that upload limits apply.

Assistant coordinators, coordinators and admins are not limited, so you can enter a stack of paper W-9s for others at once.
