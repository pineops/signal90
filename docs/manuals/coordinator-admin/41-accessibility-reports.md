# Accessibility reports

People who are signed in can report an accessibility problem from the **Accessibility** page, linked at the bottom of every page and on the Sign in page. Admins read the reports and can pass them on to the people who build Signal 90.

1. Open **Management**, then **Accessibility reports** under **System** (admins only). A **new** count shows beside it when reports are waiting.
2. Each report shows the page or screen, its status (**New**, **Sent** or **Closed**), when it came in and who sent it, and what happened.

   ![Accessibility reports](../images/coordinator-admin/41-accessibility-reports-1-desktop.webp)

3. To pass a report on, choose **Send to developers**. GitHub opens in a new tab with a new issue on the GitHub repository your release came from, already filled in: the page, what happened and the day. The button shows only on releases built on GitHub. The reporter's name, email and phone number, the agency's name and contact details, and any other email address or phone number in the text are replaced with "[removed]". Read it before you submit it on GitHub, and take out anything else that names a person or the agency, such as a street address, or a name or number written differently from how it is saved.
4. Choose **Mark as sent** once it is submitted. **Close** a report that needs nothing more, or one you dealt with yourself.

## Good to know

- Set the email address people see on the Accessibility page, and in invoice emails, under **Agency profile**, **Accessibility contact**. See [Settings](25-settings.md).
- Reports are kept with live data. In training mode the page asks you to leave training to see them.
- Opening **Send to developers** passes the report's text, with those details taken out, to GitHub in the link. The issue is not posted until you submit it, and once posted it is public. Submitting needs a GitHub account.
- A report from an account that was since removed has no **Send to developers**, because the person's name can no longer be taken out of it. Pass it on by hand if needed, leaving out anything that names them.
