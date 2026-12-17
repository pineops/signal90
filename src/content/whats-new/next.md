## Personnel
- **Given-away spots show as open.** When someone gives away their spot on a detail, the detail now shows as Open in green on the Calendar, Details and Map, like any other open spot. Before, it still showed as Filled until someone took the spot.
- **Messages by email.** Messages sent to you in Signal 90 now also come to your email. If you already changed this setting, your choice stays. You can turn it off in your Profile under Notifications.

## Coordinators
- **Billing for someone who was paid at the detail.** When you bill for someone and the vendor already paid them at the detail, tick "(name) was paid at the detail". Then choose the method and enter the check or reference number. The invoice is created as paid in one step, the person gets an alert saying so, and any copy sent to the vendor is marked PAID. You can still bill without ticking it and mark it paid later.
- **Invoices you close as paid.** When you mark an invoice paid yourself, its PDF now shows PAID, the date paid and an amount due of $0.00. The email that goes with it now says nothing is due. Before, both still showed the full amount as owed.
- **Send invoices.** Each vendor's batch now lists the email addresses it goes to. If a vendor has no billing email, a warning links to that vendor's page so you can add one before sending.
- **Approved, not sent.** This list on Payments now explains itself. These invoices were approved but not emailed, either because the vendor is set to "Approve, don't send" or because a coordinator chose not to send. Each one leaves the list when the deputy marks it paid. Use Send now only if the vendor needs a copy.
- **Shorter vendor emails.** Invoice emails no longer mention a website, replying, or asking for another format. The payment reminder now says where to tell the agency an invoice is already paid. If your agency edited these emails, the edited wording stays until you change or reset it.
- **New locations from the detail form.** On New detail and Edit detail, the Location list now ends with "Add a new location". Enter a name and address. The address gets the same map check as on the vendor's page, and the location is saved to that vendor for future details.
- **To-do.** Ops plans now appear at the top.
- **Messages by email.** Coordinators and assistant coordinators now get message emails by default, unless the agency has turned off Email for their group under Management, Notifications. Each person can change their own setting in Profile.

## Admins
- **Message email switch.** Management, Notifications has an Email switch for each group, which controls whether that group can get message emails. Admins are not emailed messages by default, but you can turn it on in your Profile.
- **Sign-in limits.** Limits on sign-in attempts and API key use are now kept in the database, so they hold across restarts.
- **A second web process.** An agency on a server with 4 or more processor cores can run a second copy of the web app for busy times, such as when new details are released. It is off by default. Whoever runs the server turns it on with one setting, and the setup guide explains how.
