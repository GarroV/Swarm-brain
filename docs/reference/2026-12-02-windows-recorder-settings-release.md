# Windows recorder settings release

Branch: `GarroV/bumblebee-win-settings-release`.
Source: verified web files from `GarroV/bumblebee-win`, commit `6871f97a`.
Scope: Settings → bumblebee download and connection instructions, localization and resolved
source-size/UI-language allowances. Native Windows source stays on its separate branch.
No API deployment, migration, key rotation or update-feed publication is part of this release.

Evidence reused: production Next build; pre-push fast checks passed; nine browser scenarios
on the isolated remote stand using synthetic API responses and Chrome for Testing 154.
Installer button was clicked and yielded the published .exe. Desktop light/dark, mobile
width, raw key copy, confirmation/cancellation, preserved Mac update and issuance failure
were exercised. No real user's key was issued. Downloaded installer SHA256 matches the
Windows-tested artifact: 7480214fd54125442166e3b080cbd67dab57306f9ab53aaa187395ae4c544405.

Owner approved immediate production publication of this prepared settings package in the
current conversation on 02 December 2026. This approval is specific to this package.
Production published successfully from main commit
`6cdb7e269e9fe1a901272ef93d73f9c5ab6a3715` through PR #1367. Cloudflare Pages
reported success. Verified at 2026-12-02 18:46 UTC on https://swarm-team.app with
Chrome for Testing and a real public demo session; no API requests were intercepted.
The named settings screen displayed the Windows installer, detected Windows,
downloaded `bumblebee-win-0.2.0-setup.exe`, and preserved the Mac setup view.
No recorder key was issued or rotated; no browser runtime errors occurred.
Screenshot and check report are in the owner's Downloads:
`bumblebee-settings-production.png`, `bumblebee-settings-production-check.json`.
Live recording-to-transcription and a Windows update between published versions
remain outside this UI verification evidence.
