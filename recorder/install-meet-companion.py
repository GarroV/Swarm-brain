#!/usr/bin/env python3
"""Register only bumblebee's native host; never change browser security or profile preferences."""
import argparse
import json
import os
import plistlib
import base64
import hashlib
import shutil
from pathlib import Path

HOST = 'io.dodobrands.bumblebee.meet'
ORIGIN = 'chrome-extension://eaohhojdekbggkleamadijfdjngaojnh/'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', type=Path, default=Path('/Applications/bumblebee.app'))
    parser.add_argument('--browser', choices=['chrome', 'chrome-for-testing', 'dia'], required=True)
    parser.add_argument('--manifest-dir', type=Path)
    args = parser.parse_args()
    app = args.app.resolve(strict=True)
    with (app / 'Contents/Info.plist').open('rb') as stream:
        info = plistlib.load(stream)
    if info.get('CFBundleIdentifier') != 'io.dodobrands.swarmrecorder':
        parser.error('unexpected application bundle')
    helper = app / 'Contents/Resources/meet-native-host'
    packaged = app / 'Contents/Resources/MeetCompanion'
    extension = packaged / 'manifest.json'
    if not os.access(helper, os.X_OK) or not extension.is_file():
        parser.error('this build does not contain the Meet companion')
    support = Path.home() / 'Library/Application Support'
    roots = {'chrome': support / 'Google/Chrome',
             'chrome-for-testing': support / 'Google/Chrome for Testing',
             'dia': support / 'Dia/User Data'}
    target = args.manifest_dir or roots[args.browser] / 'NativeMessagingHosts'
    if not target.is_absolute():
        parser.error('manifest directory must be absolute')
    def extension_id(manifest):
        key = base64.b64decode(manifest['key'], validate=True)
        return ''.join(chr(97 + int(char, 16)) for char in hashlib.sha256(key).hexdigest()[:32])
    package_manifest = json.loads(extension.read_text())
    if extension_id(package_manifest) != ORIGIN.split('/')[2]:
        parser.error('unexpected packaged extension identity')
    runtime = support / 'SwarmRecorder/MeetCompanion'
    if (runtime / 'manifest.json').exists():
        if extension_id(json.loads((runtime / 'manifest.json').read_text())) != extension_id(package_manifest):
            parser.error('existing companion directory belongs to a different extension')
    runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    for filename in ['manifest.json', 'background.js', 'relay.js', 'page-observer.js', 'content.js']:
        temporary_runtime = runtime / (filename + '.tmp')
        shutil.copyfile(packaged / filename, temporary_runtime)
        temporary_runtime.chmod(0o600)
        temporary_runtime.replace(runtime / filename)
    target.mkdir(parents=True, exist_ok=True)
    output = target / (HOST + '.json')
    manifest = {'name': HOST, 'description': 'bumblebee Meet admission bridge',
                'path': str(helper), 'type': 'stdio', 'allowed_origins': [ORIGIN]}
    if output.exists():
        previous = json.loads(output.read_text())
        if previous.get('name') != HOST or previous.get('allowed_origins') != [ORIGIN]:
            parser.error('existing native host belongs to a different registration')
    temporary = output.with_suffix('.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(manifest, stream, indent=2)
    temporary.replace(output)
    print(json.dumps({'registered': HOST, 'browser': args.browser,
                      'extension_directory': str(runtime),
                      'extension_enablement': 'unchanged; enable the packaged extension in the browser'}))


if __name__ == '__main__':
    main()
