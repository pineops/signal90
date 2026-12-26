## Coordinators
- **Past details stay on To-do until they have a contract.** To-do now lists each vendor missing a contract, with how many of its details are past and upcoming. Choose Show details under a vendor to list them. Before, a detail dropped off the list when it ended.
- **A vendor's contract covers its earlier details too.** One contract on the vendor's page now covers every detail up to its expiry date, including those from before it was signed.
- **Remove a contract added by mistake.** Choose Remove beside a contract on a vendor or a detail. Details with no other contract go back on To-do.
- **Contracts are kept.** Management, Files no longer deletes a contract that is on a detail or a vendor.

## Admins
- **API calls confirm a W-9 before it is sent.** An invoice email that would carry a W-9 is refused through the API until the call adds "confirmW9": true (or "attachW9": true when it approves or bills). If another system sends invoices for you, have it add this.
- **Starter vendor types.** An empty Vendor types list now starts with ten, such as School, Church and Business. If you already have your own list, it stays as it is.
