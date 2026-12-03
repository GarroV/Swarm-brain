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
The owner explicitly approved immediate daytime publication of this UI clarification
in the current conversation on 03 December 2026. PR #1368 was merged; production
main commit is `60a263a67d73667e95ced4f8986e7a6bea202f98`. Cloudflare Pages and the
GitHub Next.js build/type job both passed.

Verified at 2026-12-03 07:41 UTC through a real public demo session on
https://swarm-team.app, without API interception. A confirmed public meeting showed
the new status and explanation; repeated publication was absent, meeting writes
were zero and no browser runtime errors occurred. A read-only before/after fingerprint
of the reported production entry matched; its content, metadata, ownership and
privacy were unchanged. Production screenshot and JSON report are in Downloads:
`meeting-publication-production.png`, `meeting-publication-production-check.json`.
Temporary remote test server and tunnel were removed after the pre-release checks.
