# Creating a detail

1. Choose **New detail** on **Details** or **To-do**. Under **Vendor and place**, pick the **Vendor**, the **Location** and the **Type**, give it a **Title** and a **Description** (what deputies read before they sign up), and pick the **Site contact**.

   If the place is not listed, choose **Add a new location** at the end of **Location**. Enter the **Location name** and, if it has one, the **Address**, then check the map pin as you would on the vendor's page. The location is saved to the vendor with the detail; if the detail is not created, the location is not saved either. Changing the vendor clears it.

   ![The New detail page](../images/coordinator-admin/02-creating-details-1-desktop.webp)

2. Under **When**, set the **Start time** and **End time**, then the dates:
   - **One date**, or **Range** for every day between two dates.
   - **Pick dates** to choose days on the calendar.
   - Tick **Flexible times** to let deputies choose their hours between an **Earliest start** and a **Latest finish**. Tick **Allow shorter shifts** if a deputy may work part of it.

   ![Pick dates with Flexible times](../images/coordinator-admin/02-creating-details-2-desktop.webp)

3. For a series, choose **Repeat**. Pick **Starts on**, how it **Repeats** (daily, weekly or monthly), the days, and when it **Ends** (after a number of times, or on a date). Each date becomes its own detail.

   ![Repeat](../images/coordinator-admin/02-creating-details-3-desktop.webp)

4. Under **Positions**, pick each position and its **Count**. Use **Position to add** and **Add position** for a mix. Set the **Rate per hour**; blank uses the vendor's default rate, or the agency default when the vendor has none. Some positions pay more. See [Position rate differentials](03-position-rate-differentials.md).

   ![Positions](../images/coordinator-admin/02-creating-details-4-desktop.webp)

5. If there is a safety concern, fill **Officer safety (optional)**: the **Safety notes** and, with **Add an address**, each **Address of concern** and **What to know**. Deputies see it above everything else and are alerted when it changes.

   ![Officer safety](../images/coordinator-admin/02-creating-details-5-desktop.webp)

6. Under **Reminders**, choose how the people assigned are reminded before it starts. **Agency times** uses the times set under **Management**, **Reminders and locks** (72 and 24 hours before, unless the agency changed them). **Different times for this detail** lets you tick 72, 48, 24 or 2 hours before. **No reminders for this detail** turns them off. Add a **Reminder note**, for example "Check in at the north gate", to put it in every reminder. You can change all of this later in **Edit detail**.

   ![Reminders](../images/coordinator-admin/02-creating-details-8-desktop.webp)

7. Under **Ops plan and release**, tick **Ops plan required** if the Incident Commander must submit a plan, or **Hold: do not release until I release it** to keep it unreleased. Coordinators and admins can tick **Confidential** for a detail only staff and the people assigned may see (see [Confidential details](35-confidential-details.md)). **Notes for deputies** starts with the vendor's notes when you choose the vendor (blank for a vendor manager); edit or clear them as needed. Notes you typed yourself stay if you change the vendor.

   ![Ops plan and release](../images/coordinator-admin/02-creating-details-6-desktop.webp)

8. Check the **Summary** and choose **Create detail**. No alert goes out when it posts. Deputies find it in the app once it is released.

   If a detail that is not canceled already has the same vendor, location, start and end, nothing is saved and a note names that detail. Open it to check. When the second detail is meant, choose **Create detail anyway**.

## Copying a detail

Open the detail and choose **Manage this detail**. **Copy to other dates** makes copies. Pick the dates and choose **Make copy**. A copy onto a date that already has the same detail is held back the same way; choose **Make copy anyway** when it is meant. **Copy and change details** opens a new detail filled in from this one.

**Repeat this detail** on the same tab adds later dates to the detail's series. Choose how it repeats and how many more dates, then **Add to series**. A date that already has the same detail is held back the same way, so pressing it twice adds nothing; choose **Add to series anyway** when it is meant.

A copy carries the detail itself: the vendor, location and pin, title, description, notes, positions with their rate differentials, the rate, flexible times, officer safety notes and addresses with their pins, the site contact, the reminder times and note, and the attachments, contract included. It never carries people. Nobody signed up, on the backup list or working the original is copied, and nobody gets an alert. A copy also keeps **Ops plan required** and the hold, and a copy of a confidential detail stays confidential. An approved rate exception is not copied. Each copy starts with an empty roster and releases under the normal rules unless it is held or confidential. The same holds for the later dates of a **Repeat** series.

![Copy to other dates](../images/coordinator-admin/02-creating-details-7-desktop.webp)
