# API keys and data export (admins)

Keys let other systems, such as payroll, read and change Signal 90 data through the REST API.

1. Open **Management**, **System**, then **API access**.
2. Under **Make a key**, give it a **Name** (the system that will use it). Choose **Read only** or **Read and write**. Tick **W-9 downloads** only if the system must read tax forms. Set **Expires** if you want.
3. Choose **Make key**. Copy the key now. It is shown only once.

   ![API access](../images/coordinator-admin/30-api-keys-and-data-export-1-desktop.webp)

4. **Keys** lists each key with its last use. When a key is no longer needed, choose **Revoke**, then confirm with **Revoke** and the key's name. Systems using it stop at once.
5. **API reference** lists every route. **Download the OpenAPI document** for developers. Other systems read it with an API key; it is not open to anyone signed out. A detail can be read by its number as well as its id, for example `GET /api/v1/jobs/9`.

An invoice email that would carry a deputy's W-9 is not sent through the API until the call confirms it, as **Send with the W-9** does on screen. The call is refused with a message, and nothing is sent; the other system repeats it with `"confirmW9": true`. This applies to approving, sending, resending and editing an invoice. Approving or billing with `"attachW9": true` confirms it too.

## Data export

The full export is `GET /api/v1/export?format=json` (or `csv`) with an admin key. It includes every table except passwords and security tokens. Single tables are at `GET /api/v1/data/{table}`.

Use CSV to open the data in a spreadsheet and JSON to move it to another system. The CSV guards against spreadsheet formulas by putting a `'` before a value that starts with `=`, `+`, `-` (except a plain negative number), `@` or a tab, so it does not keep every value exactly. JSON keeps every value as stored.

## Before you turn off an admin

Keys belong to the admin who made them. When you choose **Deactivate user** on an admin with active keys, a warning lists the keys that will stop working. Tick **I understand these keys will stop working** before **Turn off account**. Make new keys under another admin first if a system still needs them.

## After a password reset

When an admin sets a new password with a reset link (from **Forgot password?** or one sent from **Users**), every key that admin made is revoked at once, and the audit log records each one with the reason "Password reset". This stops someone who got into the admin's email from leaving the old keys running. After a reset, make new keys for each system that still needs one.
