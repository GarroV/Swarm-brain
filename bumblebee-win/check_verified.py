#!/usr/bin/env python3
"""Reuse actual native Windows evidence only while its source inputs are unchanged."""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent


def source_hash():
    files = [p for p in ROOT.iterdir() if p.is_file() and
             (p.suffix in {'.cs', '.xaml', '.csproj', '.manifest'} or
              p.name in {'global.json', 'packages.lock.json'})]
    files += [p for p in (ROOT / 'Assets').iterdir() if p.is_file()]
    def digest(p):
        data = p.read_bytes()
        if p.suffix not in {'.png', '.ico'}:
            data = data.replace(b'\r\n', b'\n')
        return hashlib.sha256(data).hexdigest()
    lines = [p.relative_to(ROOT).as_posix() + '\0' + digest(p)
             for p in sorted(files, key=lambda p: p.relative_to(ROOT).as_posix())]
    return hashlib.sha256(('\n'.join(lines) + '\n').encode()).hexdigest()


if '--windows-only' in sys.argv:
    base = subprocess.check_output(['git', 'merge-base', 'HEAD', 'origin/main'], cwd=REPO, text=True).strip()
    paths = subprocess.check_output(['git', 'diff', '--name-only', base, 'HEAD'], cwd=REPO, text=True).splitlines()
    allowed = {'scripts/check', 'README.md', 'docs/ARCHITECTURE.md', 'docs/decisions/2026-12-02-bumblebee-win.md'}
    sys.exit(0 if any(p.startswith('bumblebee-win/') for p in paths) and
             all(p.startswith('bumblebee-win/') or p == '.github/workflows/bumblebee-win.yml' or
                 p in allowed for p in paths) else 1)

try:
    report_path = Path(sys.argv[sys.argv.index('--report') + 1]) if '--report' in sys.argv else ROOT / 'verification.json'
    report = json.loads(report_path.read_text(encoding='utf-8-sig'))
    if report['source_sha256'] != source_hash():
        raise ValueError('Windows sources changed: run build.ps1 -VerifyAudio on the Windows test machine')
    for key in ('native', 'ui'):
        if report[key].get('passed') is not True or report[key].get('checks', 0) <= 0:
            raise ValueError('Missing passing ' + key + ' verification')
    if "real WASAPI system and microphone capture" not in report['native'].get('evidence', []):
        raise ValueError('Physical Windows audio verification is missing')
    if "UI stop sends captured tracks through ingest contract" not in report['ui'].get('evidence', []):
        raise ValueError('Recording screen walkthrough is missing')
    if not report.get('artifact_sha256'):
        raise ValueError('Missing executable hash')
    print('Windows native evidence: PASS; source hash matches verified audio and desktop flow')
except (OSError, KeyError, ValueError) as error:
    print('Windows native evidence: FAIL: ' + str(error), file=sys.stderr)
    sys.exit(1)
