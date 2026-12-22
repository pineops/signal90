# Assigning and removing people

1. Open the detail and choose **Manage this detail**. **Staffing** shows the positions, the people on it and the sign-up history.
2. To add someone, choose **Assign someone**, pick the person and position, and choose **Assign**. If a rule is broken, the form lists it and you may override with a reason. Only assistant coordinators, coordinators and admins can override; a vendor manager can assign only people who pass every rule. An assistant coordinator cannot override a broken rule when assigning themselves, or a schedule conflict on their own sign-up when changing a detail's time. A coordinator, an admin or another assistant coordinator does it. Vendor logins and admins are not listed and cannot be assigned, even with an override. See [Conflicts and overrides](09-conflicts-and-overrides.md).
3. To take someone off, choose **Remove** beside their name and give the reason. Their spot opens and backups are offered it. Only a coordinator or admin takes an assistant coordinator off a detail: an assistant coordinator does not see **Remove** or **Assign a replacement** on another assistant coordinator's row, and **Assign** is refused when it would take over an assistant coordinator's offered spot.

   ![Staffing on a detail](../images/coordinator-admin/13-assigning-and-removing-1-desktop.webp)

The person gets a **You were assigned** alert, unless you untick **Tell the person**. A removed person gets **You were removed from a detail**, with your reason.

## Offered spots

Deputies cannot drop a detail. They give the spot away and stay on it, responsible, until someone takes it over. Their row shows an **Offered** chip, and the spot is open to backups first, then to anyone eligible. On an offered row you can:

- **Assign a replacement**: pick the person. They are assigned under the usual rules (a broken rule needs an override reason) and replace the deputy. Both are told.
- **Cancel the offer**: the deputy keeps the spot and is told.

These two choices go away once the detail starts.
- **Remove**: take the deputy off outright, with a reason. It counts as **Removed by coordinator**.

Each of these is audited. An offered spot nobody has taken inside the late cancellation window (**Management**, **Billing and invoices**, **Late cancellation window**) shows on To-do as **Offered spot not taken**, with the deputy, the detail number and the date, and the deputy gets a reminder. Nothing is removed automatically. A confidential detail is never offered, so for one of those, remove the deputy and assign someone yourself.

## Backup turns

While a backup has a turn on the detail, **Staffing** shows it under **Backup turns**: the position, the backup (or **All backups** when every backup is offered at once) and the deadline. How long a turn lasts comes from **Management**, **Sign-up** (see [Settings](25-settings.md)). Choose **Change this turn** to:

- **This turn only**: set a **New deadline** and choose **Save deadline**. It must be ahead, and not after first come begins or the detail starts. The next backup's turn uses the settings again.
- **Every turn on this detail**: choose a **Turn length** and **Use for every turn**. The open turn now ends that long from now, and every later turn on the detail gets the same length. **Use the settings again** goes back to the agency's ranges.
- **End this turn now**: the spot goes to the next backup, or to everyone when no backup is left.

The backup is told each new deadline. Only assistant coordinators, coordinators and admins can change a turn, and each change is audited.
