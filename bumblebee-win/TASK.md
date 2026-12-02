# Windows client — first preview

Branch: `GarroV/bumblebee-win`.
Component: `bumblebee-win`; independent Windows application and version sequence.

Owner requirement: start a Windows version in a separate branch and component.
Initial scope: recording microphone and output audio, durable local files,
existing server protocol, one expandable bee and the daily board.
The Windows client has a smaller feature scope and separate release cadence.

## Current state

Native Windows build succeeds. Physical microphone/loopback capture, queue/API
checks and a walk through the recording screen have passed on Windows 11 x64.
Screenshots were captured from the native WPF window. The portable package was
built through build.ps1, including the isolated protocol checks. Native audio
checks passed (19), desktop recording walkthrough passed (6). Evidence is saved
in verification.json and tied to the native source inputs. This is a preview,
not a team rollout; no live meetings were created during verification.

Pending recordings are bound to the authenticated account before upload. A new
key for another account cannot transfer existing audio; this is checked before
claim or ingest. Device-start failures do not claim that a recording was saved.

## Remaining before team use

- Authorised end-to-end claim/ingest on a test meeting against the live server.
- Windows-specific key provisioning and download entry in the web settings.
- Platform-aware presence/heartbeat contract without overwriting macOS presence.
- Device-specific credential lifecycle so a new device cannot revoke the other.
- Default-device changes during recording and explicit device selection.
- Installer signing, update distribution and broader Windows machine coverage.
- Meeting admission detection and the remaining macOS board features.
