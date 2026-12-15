# Meet admission observer

Experimental and disabled by default in the common build. The recorder's
`BumblebeeMeetAdmissionEnabled` preference must stay absent/false until a separate
live admission verification and explicit opt-in. Installing/packaging the companion
does not enable it. Normal Join opens the work-account URL and manual recording
remains available without the extension.

MV3 content observer for Chrome/Dia. Stable unpacked extension ID:
`eaohhojdekbggkleamadijfdjngaojnh`. `manifest.key` is a public RSA SPKI only;
the signing private key is kept separately by the owner.

The user installs/enables the extension in their browser profile and grants access
to `https://meet.google.com/*`. No account, cookies, audio, tab opening, clicking,
page modification or broad `tabs` permission is involved. The observer does not
use focus or `document.hidden` to infer admission.

The recorder tags its exact opened Meet URL with `#bumblebee-join=<intent UUID>`.
At `document_start` the observer captures that fragment once, before page scripts
can remove it. Untagged documents never emit; a tag added after startup cannot
grant admission. AccountChooser is outside the observer's origin match. The
worker requires the captured `joinNonce` to equal the pending native nonce; it
never attaches a new intent to another tab merely because the room matches.
The captured tag is consumed inside the worker; native event fields are unchanged.

`page-observer.js` reads the DOM in an isolated content-script world. Known
EN/RU prep, waiting and ended/refused screens override retained participant DOM.
Connected, displayed `[data-participant-id]` / `[data-self-name]` provide the
positive evidence, adapted from `bot/src/meet-adapter`. Leave/Present/microphone
alone are insufficient. Unknown markup stays `unknown`. These are versioned DOM
heuristics, not a documented Google admission API: real Meet and its account/UI
variants still need live verification. No such live verification is claimed here.

## Native protocol

`content → runtime.sendMessage → background → connectNative` uses host
`io.dodobrands.bumblebee.meet`. Content scripts cannot call native messaging
directly. The native host must whitelist
`chrome-extension://eaohhojdekbggkleamadijfdjngaojnh/` and use an absolute helper path.
For Chrome on macOS the user-level manifest location is
`~/Library/Application Support/Google/Chrome/NativeMessagingHosts/io.dodobrands.bumblebee.meet.json`.
Dia requires MV3; its native-host lookup/handshake must be verified on Dia rather
than assumed from Chrome. Safari needs a separately packaged Safari extension.

The worker holds a native port and requests `{type:"pending"}` every second.
The host returns `{nonce,room,createdAt,expiresAt,browser?}` (times in Unix milliseconds) for a manual Join
intent or `{pending:false}`. Reports without a matching unexpired native intent
are discarded. An accepted page report is reduced to:

```json
{"type":"state","nonce":"native-issued","room":"abc-defg-hij","state":"joined","document":"6d749457-c987-47bb-9b74-faa84cbe716e","documentStartedAt":1795769999000,"observedAt":1795770000000}
```

`state` is `lobby|waiting|joined|left|unknown`; the host replies `{ok:boolean}`.
Page text, names and supplied nonce fields are never forwarded. The worker also
checks its own extension sender, top frame, URL, room, document UUID and freshness.
`documentStartedAt` is `Math.floor(performance.timeOrigin)`, not injection time;
missing/invalid origins cause no state relay. Only a document whose navigation
started at or after the manual intent's `createdAt` is accepted. A preloaded or
reused tab stays ineligible for automatic start; explicit manual Record remains
available. The native host separately verifies the requested browser identity.
The Swift gate owns intent expiry, repeated fresh matching admission samples and
the single recording start. Disconnect/poll timeout clears the worker's intent.

MutationObserver samples are coalesced at 350ms; an independent 2s poll handles
unchanged admitted screens. Frozen/discarded documents cannot promise timely JS
execution: missing/stale observations never grant admission. No HTTP server or
remote debugging of an owner profile is required by the extension.

## Checks

```sh
cd recorder/browser-meet
node --test test/*.test.js
python3 test/cft-observer.py --chrome /path/to/Google\ Chrome\ for\ Testing
python3 test/cft-observer.py --headed --chrome /path/to/Google\ Chrome\ for\ Testing
```

The second check needs Playwright and a separate CFT executable. It intercepts
all network requests with a synthetic fixture; it tests real DOM visibility and
MutationObserver in CFT with another tab in front and focus emulation disabled for
the observed fixture. It requires `document.hasFocus()` to be false and reports
`document.hidden` separately: Chromium automation can keep it false. This check
does not prove minimized/frozen-tab behavior. It neither opens a Google
account nor records audio, installs the extension, launches a native host or
proves the live Meet/Chrome/Dia native integration.
