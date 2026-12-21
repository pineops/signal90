## Everyone
- **Every file is stored encrypted.** Contracts, ops plans, documents and the agency logo are now encrypted on the server, as W-9s always were. They open in the app as before. Files already stored are encrypted by the update.
- **No double detail requests.** A vendor login that sends the same request twice (same place, start and end) is told so, with the number of the detail already requested, instead of making a second one.

## Admins
- **A safer restore from backup.** Whoever runs the server now restores with one command. It restores into a new database and swaps it in only once that worked, keeping the old database until it is dropped. A restore or an undone update also keeps files uploaded after the backup, in a dated folder, instead of leaving them behind.
- **API: no duplicate details by mistake.** Creating a detail or a series that repeats one with the same vendor, place, start and end is refused, unless the request says `allowDuplicate: true`.
- **The health check shows less to the public.** Signed out, it says only whether the site is up. Signed in as a coordinator or admin, you also see the app mode and the training database.
- **Google address lookups are capped.** With Google maps, address checks stop at 1,000 a day for the agency, and OpenStreetMap answers the rest that day.
