"""Real CFT DOM/MutationObserver check on an intercepted synthetic page; no Meet/account/audio."""
import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--chrome", required=True)
parser.add_argument("--headed", action="store_true")
args = parser.parse_args()
root = Path(__file__).resolve().parent.parent
nonce = "63ed5503-44be-4d19-9cab-407f9b42bf00"
with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path=args.chrome, headless=not args.headed)
    context = browser.new_context()
    context.route("**/*", lambda route: route.fulfill(
        status=200, content_type="text/html", body=(root / "test/fixture.html").read_text()))
    page = context.new_page()
    page.goto(f"https://meet.google.com/abc-defg-hij#bumblebee-join={nonce}")
    navigation_start = page.evaluate("Math.floor(performance.timeOrigin)")
    page.wait_for_timeout(120)
    page.add_script_tag(path=str(root / "page-observer.js"))
    page.evaluate("""() => {
        window.observed = [];
        window.stopObserver = BumblebeeMeetObserver.observe({doc:document, location,
          pollMs:500, emit:message => window.observed.push(message)});
    }""")
    page.wait_for_function("observed.at(-1)?.state === 'lobby'")
    # Meet can remove its fragment after startup; the captured nonce is unchanged.
    page.evaluate("history.replaceState(null, '', location.pathname)")
    other = context.new_page()
    other.goto("https://fixture.invalid/")
    # Chromium automation may emulate focus in every target. Remove that emulation
    # for this fixture before testing updates while another tab is in front.
    context.new_cdp_session(page).send("Emulation.setFocusEmulationEnabled", {"enabled": False})
    other.bring_to_front()
    hidden = page.evaluate("document.hidden")
    focused = page.evaluate("document.hasFocus()")
    assert not focused, "The observed fixture must not have focus"
    results = []
    for scene, expected in [("waiting", "waiting"), ("joined", "joined"), ("left", "left"),
                            ("present", "unknown"), ("hidden", "unknown"),
                            ("waiting_ru", "waiting"), ("left_ru", "left")]:
        page.evaluate("scene => fixtureStage(scene)", scene)
        page.wait_for_function("expected => observed.at(-1)?.state === expected", arg=expected)
        report = page.evaluate("observed.at(-1)")
        assert set(report) == {"type", "room", "state", "document", "documentStartedAt", "joinNonce", "observedAt"}
        assert report["joinNonce"] == nonce
        assert report["documentStartedAt"] == navigation_start
        assert report["documentStartedAt"] <= report["observedAt"]
        results.append({"scene": scene, "state": report["state"]})
    assert len({item["document"] for item in page.evaluate("observed")}) == 1
    page.evaluate("stopObserver()")
    browser.close()
    print(json.dumps({"browser": "Chrome for Testing", "synthetic_only": True,
                      "headed": args.headed, "other_tab_frontmost": True,
                      "observed_page_hidden": hidden, "observed_page_focused": focused,
                      "checks": results}))
