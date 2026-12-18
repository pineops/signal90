# No-shows and suspensions

## Marking a no-show

1. Once the detail has started, open it, choose **Manage this detail** and find the person under **Staffing**.
2. Choose **No-show** on their row. It shows only for someone signed up. Enter the **No-show note for** them (required) and choose **Mark no-show**. A no-show counts in the personnel activity report.

   ![Staffing on a past detail](../images/coordinator-admin/15-no-shows-and-suspensions-1-desktop.webp)

A deputy who did not work a detail can also report it themselves, from the detail's bill page, with a note for the coordinator. Assistant coordinators, coordinators and admins get an alert, "(name) reported not working #(detail number)", with the note and a link to **Manage this detail**. Under **Sign-up history, oldest first**, the row reads **No-show (self-reported)** with their note. It counts the same as a no-show you mark.

## Undoing a no-show

1. Open the detail, choose **Manage this detail** and find the person's row under **Staffing**. Any no-show can be undone, whether you marked it or the person reported it.
2. Choose **Undo no-show** on their row. Enter **Why undo the no-show for** them (required) and choose **Undo no-show**. They are signed up for the detail again and get an alert with your reason. Once the detail has ended they can bill it, unless it was written off or a vendor payment hold locks it (a hold placed before the detail started); undo does not reverse a write-off. If they can bill it and the detail ended longer ago than the billing grace period, their billing lock comes back until they bill it, unless the billing lock is turned off or lifted for them.

   ![Staffing with Undo no-show on a no-show row](../images/coordinator-admin/15-no-shows-and-suspensions-3-desktop.webp)

Assistant coordinators, coordinators and admins can undo a no-show. An assistant coordinator cannot undo a no-show on themselves; a coordinator, an admin or another assistant coordinator does it. The undo is refused when the position is full, when the person is on another detail at the same time, when they are restricted from the vendor, or when the detail is canceled. No reason goes past those.

Undo also checks the other sign-up rules as they stand now, such as an hour cap, a suspension, a required shift, a billing lock or a missing W-9. If one is broken, nothing is saved and the form lists the rules. To go ahead, tick **Undo anyway: I confirm overriding these rules**, enter an **Override reason** and choose **Undo no-show** again. The reason is kept in the audit log with the rules it overrides. That the detail has already started never counts as a broken rule.

## If someone else worked it

Before anyone reports it, choose **Remove** on the deputy who did not work it, then **Assign** the person who did. Once the detail has started, assigning needs an override reason.

After a no-show, the spot shows as open: for a position with one spot, the grid reads 0 of 1 and the **Assign someone** form shows "(1 open)". **Assign** the person who worked it, with an override reason. The no-show stays on record and still counts as a no-show. It can no longer be undone while someone else holds the spot.

## Suspending someone

1. Open **Management**, **Users**, and the person.
2. Under **Suspension**, choose **Suspend user**. Give the **Reason** and, if it has an end, **Suspended until**. Tick **Remove them from details they signed up for** to open their spots.
3. Choose **Confirm suspension**. A suspended person cannot sign up, join the backups, claim a spot or take over a spot given away. With no end date they see "Suspended until lifted", and the suspension lasts until you lift it. **Lift suspension** ends it early.

   ![A suspended user](../images/coordinator-admin/15-no-shows-and-suspensions-2-desktop.webp)

> A suspension is a personnel matter. Only assistant coordinators, coordinators and admins ever see "Removed by suspension". The deputy sees a plain "Canceled", vendors see no reason, and no email or push mentions a suspension. The suspended person gets only an in-app alert, "Your account was suspended", with the reason.
