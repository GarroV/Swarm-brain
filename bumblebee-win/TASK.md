# Windows client — installable preview 0.2.0

Branch: `GarroV/bumblebee-win`.
Component: `bumblebee-win`; independent Windows application and release sequence.

Owner requirement: provide an installer for a first external user now, preserve
room for subsequent improvements and updates. Automatic calendar monitoring and
per-user diagnostics are part of the client; a complete macOS port is not required.

## Verified result

- Native Windows 11 x64 self-contained executable and per-user Inno Setup installer.
- Actual WASAPI microphone/loopback capture and the expanded/collapsed recording screen.
- Queue, retry, ownership, API upload contract, calendar reminders/removals/auth failures,
  diagnostics contract, import of a web setup command without execution, signed-manifest
  verification and rejection of a modified manifest/foreign download host.
- Native checks: 26 passed. Recording screen walkthrough: 6 passed, with screenshots.
- Real installer: install, executable identity, startup/limited maintenance registration,
  reinstall preserving data, uninstall preserving data and removing registration passed.
- `verification.json` binds native evidence to sources and EXE. Installer hash and
  five installer checks are in `installer-verification.json`.
- Installer, user instruction and native screen images copied to the owner's Downloads;
  downloaded installer SHA256 matches the tested installer.
- Knowledge instruction saved and retrieved from Roy:
  `83a93efa-b5cc-4e55-bd27-697c8e746345` (02 December 2026).
- Public prerelease installer published as `bumblebee-win-0.2.0`; Roy instruction
  updated with the direct download URL. Existing updater feeds remain unchanged.
- Test tasks and test installation removed from the shared Windows stand afterward.

No production meeting or audio upload was created by these isolated checks.
No production API, web settings, macOS release or update feed was deployed.

## Explicit preview limits

- Live account/calendar and a complete server transcription will be first exercised
  with the recipient's own key and a deliberate test meeting.
- Windows update client, signature verification, idle gate, helper and rollback are
  implemented. No Windows feed has been published; replacement between two actual
  published versions has not yet been exercised. Until publication, periodic checks
  may report an unavailable channel. Reinstallation preserves user data.
- Installer has no publisher certificate yet and can trigger a Windows warning.
- Operational diagnostics can be inspected remotely from recorder_diagnostics,
  by authenticated user plus installation ID. Remote desktop control is not bundled.
- Meeting admission detection is absent: users start recording after joining.
- Shared device credential lifecycle and platform-aware presence remain server work;
  do not rotate an existing Mac credential when connecting a second device.
- Default audio-device changeover during a recording is not implemented.

## Web installation screen correction

The canonical user flow is Settings → bumblebee. Added a visible Windows installer
link, Mac/Windows setup selection, raw Windows key copy, confirmation before replacing
an existing key and failure feedback. Downloading does not issue or rotate credentials.
The original Mac update action remains separate. The named screen was exercised through
the actual production web build on the isolated remote stand with synthetic API data;
no real user's credential was issued or replaced. The web-only package was published from `GarroV/bumblebee-win-settings-release`
through PR #1367, production main commit `6cdb7e269e9fe1a901272ef93d73f9c5ab6a3715`.
Production verification used a real public demo session without API interception:
Settings → bumblebee, Windows detection, actual EXE download and the Mac setup view
passed; no key was issued or rotated and no runtime error occurred.
The deployment report and screenshot were delivered in Downloads. This completes
the settings publication; the explicit native-preview limits above still apply.
