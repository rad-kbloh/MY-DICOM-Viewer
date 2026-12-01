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
the Query dialog and stored in settings.

## Option A — a server that already speaks DICOMweb (recommended)

Point the Query dialog at it. Common bases:

| Server | Base URL | Notes |
| --- | --- | --- |
| Orthanc (≥ 1.9, built-in plugin) | `http://localhost:8042/dicom-web` | enable CORS or run the viewer on the same origin |
| dcm4chee ARC | `https://pacs/aets/DCM4CHEE/rs` | |
| Google Healthcare API | `https://healthcare.googleapis.com/v1/projects/…/dicomStores/…/dicomWeb` | OAuth bearer token in the credentials field |
| this bridge | `http://localhost:5000` | see below |

**CORS**: the server must answer preflight `OPTIONS` and send
`Access-Control-Allow-Origin`, `Access-Control-Allow-Headers: authorization, accept, content-type`
and `Access-Control-Allow-Methods: GET, POST, OPTIONS`. The viewer already handles the
preflight; if a query fails with a network/CORS message, that header set is the first
thing to check.

## Option B — DIMSE-only PACS: use the bridge

`server/dicom_bridge.py` translates the four endpoints above into C-FIND / C-MOVE /
C-STORE against your PACS:

```
pip install flask pydicom pynetdicom
python3 server/dicom_bridge.py --pacs-host 127.0.0.1 --pacs-port 4242 --pacs-aet ORTHANC \
                               --aet WEBVIEWER --scp-port 11114 --http-port 5000
```

Then set the viewer's DICOMweb server to `http://localhost:5000`.

* `GET /echo` performs a C-ECHO connectivity check.
* Retrieval uses **C-MOVE** with the bridge itself as move destination, so its AE title
  (`WEBVIEWER` by default) must be registered on the PACS (Orthanc `DicomModalities`,
  dcm4chee *move destinations*). If the PACS answers `0xA801 move destination unknown`,
  register it. Behind NAT/VPN, prefer a PACS with DICOMweb or C-GET.
* The bridge is a reference implementation — read it before exposing it on a network,
  and add authentication if it leaves localhost.

## Patient identity editing

`src/dicom/identity.ts` patches the loaded files byte-for-byte instead of re-encoding
them:

* value shortened → the existing value field is space-padded (length unchanged);
* value lengthened → bytes are inserted and the explicit-VR length field is updated;
* tag missing from the file → the field is disabled in the dialog with an explanation;
* only printable ASCII is written (DICOM default character set) — re-tag the character
  set first if you need `ISO_IR 100` or Unicode;
* the patched buffer is re-parsed, so Study/Series/SOP UIDs stay identical and existing
  measurements keep their keys;
* the study header in the panel is refreshed from the new values.

Changes apply to the **loaded** files only: use **Export** (PNG/JPEG) or **Send**
(STOW-RS) to write them out. This is an editing tool, not a de-identification tool —
removing identity completely also requires private tags, curves/overlays and the
dedication tags (`0012,0062` De-identification Method, …).
