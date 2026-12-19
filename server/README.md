# Networking: patient ID editing, DICOM send, query & retrieve

The viewer runs entirely in the browser, which has **no TCP socket**. Classic DIMSE
services (C-ECHO / C-FIND / C-MOVE / C-STORE) therefore cannot run in the page.
Everything is built around **DICOMweb** (PS3.18), which is plain HTTP — the browser
native option — plus an optional bridge for PACs that only speak DIMSE.

## What the viewer already implements

| Feature | Where | Protocol |
| --- | --- | --- |
| Patient ID / name / birth date / sex / accession editor | study panel → **Edit ID** | in-place byte patch of the loaded files (`src/dicom/identity.ts`) |
| Query studies | toolbar → **Query** | QIDO-RS `GET {base}/studies` |
| Retrieve studies | Query dialog → **Retrieve** | `GET {base}/studies/{uid}/metadata` + WADO-RS instances |
| Send studies | toolbar / study panel → **Send** | STOW-RS `POST {base}/studies` |
| Client implementation | `src/dicom/dicomweb.ts` | |
| UI | `src/components/QueryDialog.tsx`, `src/components/PatientDialog.tsx` | |

### The four endpoints the client calls

```
GET  {base}/studies?PatientID=..&PatientName=*..*&StudyDate=YYYYMMDD-YYYYMMDD&AccessionNumber=..&Modality=CT,MR&limit=200
     -> 200 application/dicom+json   (array of study-level datasets)

GET  {base}/studies/{StudyInstanceUID}/metadata
     -> 200 application/dicom+json   (array of instance-level datasets; needs
                                      00080018 SOP Instance UID + 0020000E Series UID)

GET  {base}/studies/{study}/series/{series}/instances/{sop}
     Accept: application/dicom
     -> 200 application/dicom        (one Part-10 file per instance)

POST {base}/studies
     Content-Type: multipart/related; type="application/dicom"; boundary=...
     Accept: application/dicom+json
     -> 200 accepted, 409 with a DICOM JSON Failed SOP Sequence
```

`{base}` and optional credentials (`user:pass` or `Bearer <token>`) are entered in
the Query dialog and stored in this browser's settings. Treat a saved authentication
string as sensitive and avoid saving long-lived credentials in a shared browser profile.
STOW-RS uploads are sent sequentially in multipart batches (up to 32 MiB or 40 objects
per request by default); one object larger than the byte limit is sent alone.

## Option A — a server that already speaks DICOMweb (recommended)

Point the Query dialog at it. Common bases:

| Server | Base URL | Notes |
| --- | --- | --- |
| Orthanc (≥ 1.9, built-in plugin) | `http://localhost:8042/dicom-web` | enable CORS or run the viewer on the same origin |
| dcm4chee ARC | `https://pacs/aets/DCM4CHEE/rs` | |
| Google Healthcare API | `https://healthcare.googleapis.com/v1/projects/…/dicomStores/…/dicomWeb` | OAuth bearer token in the credentials field |
| this bridge | `http://localhost:5000` | see below |

**CORS**: the PACS/bridge must answer preflight `OPTIONS` and allow the viewer's exact
origin plus `authorization, accept, content-type` request headers and `GET, POST, OPTIONS`
methods. Do not use `Access-Control-Allow-Origin: *` for a PACS handling patient data.
The bridge only returns CORS headers for origins explicitly supplied with `--cors-origin`;
its default is to allow none. The viewer sends the browser's normal preflight automatically.

## Option B — DIMSE-only PACS: use the bridge

`server/dicom_bridge.py` translates the four endpoints above into C-FIND / C-MOVE /
C-STORE against your PACS:

```bash
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r server/requirements.txt
python3 server/dicom_bridge.py --pacs-host 127.0.0.1 --pacs-port 4242 --pacs-aet ORTHANC \
                               --aet WEBVIEWER --scp-port 11114 --http-port 5000 \
                               --cors-origin http://localhost:5173
```

Both HTTP and C-STORE listeners bind to `127.0.0.1` by default. The example CORS origin
above is for Vite's usual local development origin; replace it with the exact origin that
serves your viewer. Then set the viewer's DICOMweb server to `http://localhost:5000`.
For a double-clicked `file://` viewer, `Origin` is the shared value `null`, not a unique
file identity; prefer serving the viewer from a local HTTP origin instead. If you must use
`file://`, explicitly set `--cors-origin null` and configure bridge HTTP Basic Auth—the
bridge refuses to allow `null` without authentication. Enter those bridge credentials in
the viewer's DICOMweb authentication field.

* `GET /echo` performs a C-ECHO connectivity check.
* Retrieval uses **C-MOVE** with the bridge itself as move destination, so its AE title
  (`WEBVIEWER` by default) must be registered on the PACS (Orthanc `DicomModalities`,
  dcm4chee *move destinations*). If the PACS answers `0xA801 move destination unknown`,
  register it. Behind NAT/VPN, prefer a PACS with DICOMweb or C-GET.
* Retrieved files are kept in a private temporary directory, pruned after 15 minutes of
  inactivity on the next bridge request, and removed when the process exits normally.
  A force-killed process may leave the temporary directory behind; protect the host's
  temporary storage and inspect it after abnormal termination.
* STOW requests are capped at 256 MiB by default (`--max-request-mb` changes this).
* **Do not expose this reference bridge directly to an untrusted network.** To bind HTTP
  beyond loopback, provide `DICOM_BRIDGE_USERNAME` and `DICOM_BRIDGE_PASSWORD` (or the
  equivalent `--auth-user` / `--auth-password` options), set `--allow-remote`, choose an
  exact `--cors-origin`, and terminate TLS with a trusted HTTPS reverse proxy. Never use
  `--cors-origin *`; the bridge rejects wildcard origins. The Flask development server is
  not a production deployment server.
* The DIMSE C-STORE listener has no application-level authentication. A remote C-MOVE SCP
  bind requires `--allow-remote`, but that is only an opt-in, not access control. Restrict
  the SCP port at the host firewall to the configured PACS, or use a VPN/private network.
  If the PACS cannot reach loopback, use `--scp-host 0.0.0.0 --allow-remote` only with
  firewall rules in place.

## Patient identity editing

`src/dicom/identity.ts` patches the loaded files byte-for-byte instead of re-encoding
them:

* value shortened → the existing value field is space-padded (length unchanged);
* value lengthened → bytes are inserted and the correct value-length field is updated;
  the file is reparsed after each insertion so later tags use their new offsets;
* Explicit VR Little Endian, Implicit VR Little Endian, and Explicit VR Big Endian are
  handled; Deflated Explicit VR Little Endian is rejected rather than patched unsafely;
* DICOM field limits are enforced, and a missing tag is reported instead of invented;
* only printable ASCII is written (DICOM default character set) — re-tag the character
  set first if you need `ISO_IR 100` or Unicode;
* the patched buffer is re-parsed, so Study/Series/SOP UIDs stay identical and existing
  measurements keep their keys;
* the study header in the panel is refreshed from the new values.

Changes apply to the **loaded** files only. Use **DICOM Export** to write the modified
DICOM objects to a ZIP archive, or **Send** (STOW-RS) to transmit them. PNG/JPEG exports
are rendered images and do not contain the patched DICOM metadata. This is an editing tool,
not a de-identification tool — removing identity completely also requires private tags,
curves/overlays and the de-identification tags (`0012,0062`, …).
