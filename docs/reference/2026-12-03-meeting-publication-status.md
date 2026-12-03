# Meeting publication status clarity

Branch: `GarroV/meeting-publish-button-1203`.
Screen: meeting detail in the right panel.

A reported missing publication action was checked against production using a
read-only query. The entry was already confirmed and shared; its recorder meeting
was in_base. Hiding the repeated publication action in this state is intentional.
The small shared-storage badge did not clearly communicate publication status.

The detail panel now explicitly marks confirmed, non-private meetings as published
to the team and explains that saved edits are immediately visible. Pending entries
retain the existing publication action, with a clearer label. Personal meetings
are never marked as team-published. No permissions, backend behavior, notification
or production data changes are part of this patch.

Verification: production Next build; language/catalog checks; three real browser
scenarios on the isolated remote stand with fixture API responses. Shared confirmed,
pending-to-published (one PATCH using the existing contract), and confirmed personal
states passed. Screenshot `meeting-publication-status.png` and test report
`meeting-publication-check.json` were delivered in Downloads.
Production publication of this UI clarification is not yet authorized.
