#!/usr/bin/env python3
"""Sign a Windows update manifest with an operator-held key. Does not publish."""
import argparse
import base64
import datetime as dt
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser()
parser.add_argument('--exe', type=Path, required=True)
parser.add_argument('--key', type=Path, required=True)
parser.add_argument('--version', required=True)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
if not all(x.isdigit() for x in args.version.split('.')) or len(args.version.split('.')) != 3:
    parser.error('version must contain three numeric components')
public = subprocess.check_output(['openssl', 'pkey', '-in', str(args.key), '-pubout'], stderr=subprocess.DEVNULL).decode().strip()
source = (Path(__file__).parent / 'UpdateService.cs').read_text()
if public not in source:
    parser.error('signing key does not match the client trust anchor')
payload = json.dumps(dict(Version=args.version,
    Url=f'https://github.com/GarroV/Swarm-brain/releases/download/bumblebee-win-{args.version}/bumblebee-win.exe',
    Sha256=hashlib.sha256(args.exe.read_bytes()).hexdigest(), Length=args.exe.stat().st_size,
    Expires=(dt.datetime.now(dt.timezone.utc)+dt.timedelta(days=60)).isoformat()), separators=(',', ':'))
with tempfile.TemporaryDirectory() as folder:
    plain = Path(folder)/'payload'; plain.write_bytes(payload.encode())
    signature = subprocess.check_output(['openssl', 'dgst', '-sha256', '-sign', str(args.key), str(plain)])
args.output.write_text(json.dumps(dict(Payload=payload, Signature=base64.b64encode(signature).decode()), indent=2)+'\n')
print(args.output.name)
