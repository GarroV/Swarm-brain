# Personal Scriba notifications

Settings → Integrations → Scriba includes a personal Telegram notification switch. Existing and new accounts default to enabled. The switch applies to operational messages sent by `meeting-notice`: admission reminders, silence and recording failures, including notices received as another meeting's accepted participant.

`GET/PUT /scriba/notifications` reads or changes only the authenticated account's `allowed_users.scriba_notifications`. PUT accepts only `{ enabled: boolean }`; demo writes are rejected. The UI displays a saved state only after a successful response and retains the previous value on failure.

Each recipient's preference is checked before sending. A read failure does not send blindly. Muting does not change calendar autojoin, recording, other recipients or the bot's departure rules. The launcher's muted attempts are recorded as `suppressed`, with `delivered:false, suppressed:true`; they retain the existing server-controlled attempt count and door schedule. They are never recorded as delivered. Muted co-recipients are skipped independently.

Release order: migration `20261204110000_scriba_notifications.sql`, bot client supporting explicit suppression, then API/notice functions and web. The client must precede the server suppression response. No production setting is changed by preparing this feature.
