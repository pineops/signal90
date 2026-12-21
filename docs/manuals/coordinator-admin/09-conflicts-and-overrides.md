# Conflicts and overrides on time edits

When an edit moves a detail's time, Signal 90 checks every deputy on it again for overlapping details and hour caps.

1. Change the times in **Edit detail** or a bulk edit, and save.
2. If a deputy would be double-booked or over a cap, nothing is saved. The panel says **This change double-books or overloads a deputy** and lists each conflict: who, and which rule.
3. Resolve it: change the times again, or remove the deputy from one of the details.
4. Or override it: tick **Save anyway: I confirm these deputies stay on with the conflicts above**, type a **Reason for the override**, and save. In **Edit detail** the button reads **Save with override**; in a bulk edit it stays **Save all**. The reason is kept in the audit log with the deputies and conflicts.

Assigning works the same way. If a placement breaks a rule, the form lists **This placement breaks these rules**, and you must tick **Assign anyway: I confirm overriding these rules** and give an **Override reason**. A vendor's restriction on a deputy cannot be overridden.

> Only assistant coordinators, coordinators and admins can place a deputy into a conflict, and vendor managers on their vendors' details when a time edit causes it. Other deputies are never allowed to. An assistant coordinator or a vendor manager cannot do it for their own sign-up: someone else who may override does it; see [Assigning and removing people](13-assigning-and-removing.md).
