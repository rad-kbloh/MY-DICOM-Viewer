#!/usr/bin/env bash
# Build the viewer, refresh the downloadable root copy and re-create the zip.
set -euo pipefail
cd "$(dirname "$0")"

echo "── npm ci (skipped when node_modules exists)"
[ -d node_modules ] || npm ci

echo "── building and synchronizing standalone viewer copies"
npm run build

echo "── packing webdicom-viewer.zip"
rm -f webdicom-viewer.zip
python3 - "$PWD" <<'PY'
import os, sys, zipfile
root = sys.argv[1]
files = [
    ('WebDICOM-Viewer.html', 'WebDICOM-Viewer.html'),
    ('dist/index.html', 'dist/index.html'),
    ('README.md', 'README.md'),
    ('server/README.md', 'server/README.md'),
    ('server/dicom_bridge.py', 'server/dicom_bridge.py'),
    ('server/requirements.txt', 'server/requirements.txt'),
]
with zipfile.ZipFile(os.path.join(root, 'webdicom-viewer.zip'), 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for src, arc in files:
        p = os.path.join(root, src)
        if os.path.exists(p):
            z.write(p, arc)
            print(f'   + {arc}  ({os.path.getsize(p):,} bytes)')
        else:
            raise FileNotFoundError(f'missing required package file: {src}')
PY

echo
echo "done:"
ls -la WebDICOM-Viewer.html webdicom-viewer.zip
echo
echo "Open WebDICOM-Viewer.html in a browser, or unzip webdicom-viewer.zip and open it from there."
