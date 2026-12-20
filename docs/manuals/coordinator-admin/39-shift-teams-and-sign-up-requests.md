# Shift teams and sign-up requests

Shift teams tell Signal 90 when each deputy works for the agency. Sign-up is refused during a deputy's shift and, if the agency sets a rest rule, when a detail ends too close to the next shift. A deputy can ask you to approve a sign-up that only their shift, the rest rule or a missing flag stops. Deputies ask for their own shift, or a change of shift, from **Profile**, and you approve it on **To-do**.

## Teams and shift times

1. Open **Management**, then **Shift teams**.
2. Choose **Add team**. Enter the **Name** (such as Alpha), pick the **Pattern** (such as **2-2-3 (14 days)**) and the **First work day**, day 1 of the pattern. For **Monday to Friday (7 days)**, such as a 7 AM to 3 PM day program, pick a Monday. For any other rotation pick **Custom** and type the **Custom pattern**, one digit per day: 1 works, 0 off. Choose **Add team**.
3. Choose **Add the opposite team** beside a team, enter the new team's name and save. The new team has the same pattern, started so it works exactly the first team's days off (7 days later for 2-2-3). A pattern with no exact opposite, such as 4 on, 3 off, is refused; add that team with its own first work day.
4. Under **Shift times**, choose **Add shift time**. Set the **Start** and **End**. An end before the start ends the next day, so 6 PM to 6 AM is a night shift. Leave **Label** blank to use the times, such as "6 AM to 6 PM".
5. **Edit** changes a team or a shift time. **Remove** asks first. A team or shift time people are on cannot be removed until you move them to another one.

   ![Shift teams and shift times](../images/coordinator-admin/39-shift-teams-and-sign-up-requests-1-desktop.webp)

## Flexible

Every agency has a built-in **Flexible** team and a built-in **Flexible** shift time, last in each list and on every menu where you pick a shift. Use them for people with no fixed days or hours, such as reserve or posse members. They show "Built in. For people with no fixed days or hours." with **Pattern: None** or **Hours: None**, and have no **Edit** or **Remove**. A shift time of your own cannot be named Flexible.

- A person whose team or shift time is Flexible, or both, has a shift, so **Require a shift to sign up** lets them sign up.
- Signal 90 cannot tell when they are on duty, so sign-up skips the shift check and the rest check for them.
- You can mix them: the Flexible team with 6 AM to 6 PM, or Alpha with the Flexible time. The shift reads "Flexible" when both are Flexible, otherwise "Alpha, Flexible" or "Flexible, 6 AM to 6 PM".
- A change to Flexible never lists sign-ups it would block.
- Deputies can ask for Flexible on **Profile** like any other shift, and you approve it on **To-do**.

> Shift times can be close enough rather than exact. If the agency lists only 6 AM to 6 PM and 6 PM to 6 AM, a deputy who really works 5 AM to 5 PM is checked against 6 to 6. When that blocks a detail they could work, they ask you for approval.

## Putting deputies on a shift

1. When you invite someone, pick their **Team** and **Shift time** on the invite form. For someone already added, open them under **Management**, **Users**. In the **Shift** card pick a **Team** and a **Shift time**, then choose **Save shift**. Choose **None** for both to take them off their shift. A team always needs a shift time, and a shift time a team.
2. For many people at once, tick them on **Users**, choose **Change selected**, then **Set shift**. Pick the **Team** and **Shift time** and choose **Review change**. People already on that shift are skipped. See [Users and ranks](24-users-and-ranks.md).

The deputy sees "Your shift: Alpha 6 AM to 6 PM." on **Profile**. Setting their shift yourself ends any shift request they have waiting, and they are told. Their own **My schedule** stays private to them and is not used for these checks.

## Sign-ups a new shift would block

Before a shift change is saved, Signal 90 lists the person's upcoming sign-ups and backup places that the new shift would block: details during a shift of the new team and time, or ending inside the rest before one. Each line names the detail, its date and time, and links to it.

- In the **Shift** card, the list shows when you choose **Save shift**. Choose **Save anyway** to go ahead, or **Cancel**.
- In **Set shift** for many people, the review step lists them under each person's name.
- On **To-do**, each shift request shows the sign-ups approving it would block.

Going ahead leaves those sign-ups as they are. Handle each one on its detail, for example by removing the person or setting their planned times.

## Requiring a shift to sign up

**Management**, **Sign-up**, **Require a shift to sign up** (off by default): while it is on, and the agency has at least one team and one shift time of its own (the built-in Flexible ones do not count), nobody can sign up, join a backup list or take an offered spot without a shift. The rule reads "Set your shift on Profile before you sign up." (coordinators and admins see "Set your shift on your user page before you sign up."), or "Your shift request is waiting for a coordinator's approval." once they have asked. A person on Flexible has a shift. It cannot be approved past with **Request approval**. Deputies with no shift see the same words on **Home**, with **Open Profile**.

## Shift requests

A deputy picks a **Team**, a **Shift time** and the date they want it to start on **Profile**, adds a note if they like, and chooses **Request shift**. Their first shift waits for approval like any change. A new request replaces the one waiting, and they can withdraw it until you answer. Deputies and assistant coordinators send shift requests; coordinators and admins set their own shift on their user page, with no approval.

1. Open **To-do**. **Shift requests** lists them oldest first: the deputy, the shift they ask for, their current shift, the date they want it to start, their note, and the sign-ups it would block. The person's **Shift** card on their user page shows the request too.
2. Type a **Note** if you want the deputy to see one, then choose **Approve** or **Deny**. **Approve** sets the shift today, whatever date they asked for. **Deny** keeps their shift as it is. The deputy is told either way, with your note.

A request ends on its own when you set the person's shift yourself, when its team or shift time is removed, or when the account is turned off or made a vendor account. The deputy is told.

## Rest before a shift

**Management**, **Sign-up**, **Rest before a shift (hours)**: no detail may end within this many hours before a deputy's shift starts. For example, with 8 hours a detail ending at 1 AM is refused for someone starting at 6 AM. Leave it blank for no rest rule. The **Shift teams** page shows the current setting with a link to change it.

## Sign-up requests

When the only checks that stop a deputy are their shift, the rest rule or a missing flag, and a spot is open to them, they can choose **Request approval** with a note. The request never holds the spot: others can still sign up.

1. Open **To-do**. **Sign-up requests** lists them oldest first: the deputy, the detail, its date and time, the position, the checks that failed and the deputy's note. The same requests show on the detail under **Manage this detail**.
2. Type a **Note** if you want the deputy to see one, then choose **Approve** or **Deny**. **Approve** signs them up with only the checks they asked about that still stop them set aside. Every other rule still applies, and a later change to their planned times still sets aside only those checks.
3. An approval does not go through when:
   - a backup has the spot on offer. "A backup has this spot on offer right now. Try again once the offer ends." The request stays open.
   - the detail is on hold or not yet released. "This detail isn't open for sign-up right now. Try again once it is." The request stays open.
   - the spot filled, the detail closed or started, another rule now stops them (such as their rank, an hour cap or a flag removed since they asked), or the sign-up warning changed. The request ends, you see "This request ended:" and why, and the deputy is told.

Open requests also end on their own when the position fills, the detail is canceled, declined or starts, the sign-up warning changes or another rule now stops the deputy. A detail on hold does not end them. A spot that opens again later does not reopen an ended request. The deputy can withdraw a request until you answer it.
