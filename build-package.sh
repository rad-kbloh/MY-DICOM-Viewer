#!/usr/bin/env bash
# Build the viewer, refresh the downloadable root copy and re-create the zip.
set -euo pipefail
cd "$(dirname "$0")"

echo "── npm install (skipped when node_modules exists)"
[ -d node_modules ] || npm install

echo "── building"
npm run build

echo "── refreshing standalone viewer copies"
cp dist/index.html WebDICOM-Viewer.html
cp dist/index.html WebDICOM-Viewer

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
]
with zipfile.ZipFile(os.path.join(root, 'webdicom-viewer.zip'), 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for src, arc in files:
        p = os.path.join(root, src)
        if os.path.exists(p):
            z.write(p, arc)
            print(f'   + {arc}  ({os.path.getsize(p):,} bytes)')
        else:
            print(f'   ! skipped missing {src}')
PY

echo
echo "done:"
ls -la WebDICOM-Viewer.html webdicom-viewer.zip
echo
echo "Open WebDICOM-Viewer.html in a browser, or unzip webdicom-viewer.zip and open it from there."
