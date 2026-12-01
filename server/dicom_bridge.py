#!/usr/bin/env python3
"""
DIMSE <-> DICOMweb bridge for the WebDICOM viewer.

A browser has no TCP socket, so it cannot speak classic DIMSE (C-ECHO / C-FIND /
C-MOVE / C-STORE). This small server exposes the four DICOMweb endpoints the viewer
uses and translates them into DIMSE against your PACS:

    GET  /studies                                   -> C-FIND  (STUDY level, QIDO-RS)
    GET  /studies/<uid>/metadata                    -> C-FIND  (SERIES + INSTANCE level)
    GET  /studies/<s>/series/<se>/instances/<sop>   -> C-MOVE  (SERIES level) + raw bytes
    POST /studies                                   -> C-STORE for every multipart part (STOW-RS)
    GET  /echo                                      -> C-ECHO  (connectivity check)

Setup:
    pip install flask pydicom pynetdicom
    python3 dicom_bridge.py --pacs-host 127.0.0.1 --pacs-port 4242 --pacs-aet ORTHANC \
                            --aet WEBVIEWER --scp-port 11114 --http-port 5000

Then in the viewer: Query dialog -> DICOMweb server = http://localhost:5000

This is a reference implementation: it assumes the PACS has the bridge's AE title
registered as a move destination (Orthanc "DicomModalities", dcm4chee device
"move destinations"). If C-MOVE answers 0xA801 (move destination unknown) either
register it or use a PACS that already provides DICOMweb.
"""

from __future__ import annotations

import argparse
import io
import os
import tempfile
import threading

from flask import Flask, Response, abort, jsonify, request
from pydicom import dcmread
from pynetdicom import AE, StoragePresentationContexts, evt
from pynetdicom.sop_class import (
    StudyRootQueryRetrieveInformationModelFind,
    StudyRootQueryRetrieveInformationModelMove,
    Verification,
)

# --------------------------------------------------------------------------
# configuration
# --------------------------------------------------------------------------

PARSER = argparse.ArgumentParser(description="DIMSE <-> DICOMweb bridge")
PARSER.add_argument("--pacs-host", default="127.0.0.1")
PARSER.add_argument("--pacs-port", type=int, default=4242)
PARSER.add_argument("--pacs-aet", default="ORTHANC")
PARSER.add_argument("--aet", default="WEBVIEWER", help="AE title of this bridge (must be a registered move destination)")
PARSER.add_argument("--scp-port", type=int, default=11114, help="port of the local C-STORE SCP used by C-MOVE")
PARSER.add_argument("--http-port", type=int, default=5000)
ARGS = PARSER.parse_args()

RETRIEVE_DIR = tempfile.mkdtemp(prefix="dicom-bridge-")
_lock = threading.Lock()
_app = Flask(__name__)
_scp = None


def _pacs_ae() -> AE:
    ae = AE(aet=ARGS.aet)
    ae.add_requested_context(StudyRootQueryRetrieveInformationModelFind)
    ae.add_requested_context(StudyRootQueryRetrieveInformationModelMove)
    ae.add_requested_context(Verification)
    for uid in StoragePresentationContexts:
        ae.add_requested_context(uid)
    return ae


def c_find(identifier):
    """Run a C-FIND and return the matching datasets."""
    ae = _pacs_ae()
    assoc = ae.associate(ARGS.pacs_host, ARGS.pacs_port, ae_title=ARGS.pacs_aet)
    if not assoc.is_established:
        raise RuntimeError(f"could not associate with {ARGS.pacs_aet}@{ARGS.pacs_host}:{ARGS.pacs_port}")
    found = []
    try:
        for status, ds in assoc.send_c_find(identifier, StudyRootQueryRetrieveInformationModelFind):
            if status and status.Status in (0xFF00, 0xFF01) and ds:
                found.append(ds)
    finally:
        assoc.release()
    return found


def _on_c_store(event):
    ds = event.dataset
    ds.file_meta = event.file_meta
    path = os.path.join(RETRIEVE_DIR, f"{ds.SOPInstanceUID}.dcm")
    try:
        ds.save_as(path, enforce_file_format=True)
    except TypeError:  # pydicom < 3
        ds.save_as(path, write_like_original=False)
    return 0x0000


def ensure_scp():
    """Local C-STORE SCP that receives the instances pushed back by C-MOVE."""
    global _scp
    with _lock:
        if _scp is None:
            ae = AE(aet=ARGS.aet)
            for uid in StoragePresentationContexts:
                ae.add_supported_context(uid)
            _scp = ae.start_server(("", ARGS.scp_port), block=False, evt_handlers=[(evt.EVT_C_STORE, _on_c_store)])
    return _scp


def c_move(study_uid: str, series_uid: str = "") -> int:
    """Ask the PACS to push instances to this bridge. Returns the number received."""
    ensure_scp()
    before = set(os.listdir(RETRIEVE_DIR))
    ae = _pacs_ae()
    assoc = ae.associate(ARGS.pacs_host, ARGS.pacs_port, ae_title=ARGS.pacs_aet)
    if not assoc.is_established:
        raise RuntimeError("association refused for C-MOVE")
    ident = _dataset(
        QueryRetrieveLevel="SERIES" if series_uid else "STUDY",
        StudyInstanceUID=study_uid,
        SeriesInstanceUID=series_uid,
    )
    try:
        for status, _ in assoc.send_c_move(ident, ARGS.aet, StudyRootQueryRetrieveInformationModelMove):
            if status and status.Status == 0xA801:
                raise RuntimeError(
                    f"move destination '{ARGS.aet}' is not registered on the PACS "
                    f"(add it to DicomModalities / move destinations)"
                )
    finally:
        assoc.release()
    # give the push a moment to finish writing
    for _ in range(100):
        if any(name.endswith(".dcm") for name in set(os.listdir(RETRIEVE_DIR)) - before):
            break
        import time

        time.sleep(0.1)
    return len(set(os.listdir(RETRIEVE_DIR)) - before)


def c_store(datasets) -> int:
    ae = _pacs_ae()
    assoc = ae.associate(ARGS.pacs_host, ARGS.pacs_port, ae_title=ARGS.pacs_aet)
    if not assoc.is_established:
        raise RuntimeError("association refused for C-STORE")
    sent = 0
    try:
        for ds in datasets:
            status = assoc.send_c_store(ds)
            if status and status.Status == 0x0000:
                sent += 1
    finally:
        assoc.release()
    return sent


def _dataset(**fields):
    ds = Dataset()
    for key, value in fields.items():
        if value:
            setattr(ds, key, value)
    return ds


# --------------------------------------------------------------------------
# DICOM JSON (the subset the viewer reads)
# --------------------------------------------------------------------------

_STUDY_TAGS = [
    "StudyDate", "StudyTime", "AccessionNumber", "ModalitiesInStudy", "StudyDescription",
    "PatientName", "PatientID", "PatientBirthDate", "PatientSex",
    "StudyInstanceUID", "StudyID", "NumberOfStudyRelatedSeries", "NumberOfStudyRelatedInstances",
]
_INSTANCE_TAGS = ["SOPInstanceUID", "StudyInstanceUID", "SeriesInstanceUID", "Modality", "Rows", "Columns"]


def _elem_json(ds, keyword: str):
    try:
        el = ds[keyword]
    except (KeyError, TypeError):
        return None
    vr = el.VR
    if vr == "SQ":
        return None
    value = el.value
    if value in ("", None):
        return {"vr": vr}
    values = str(value).split("\\") if el.VM > 1 else [value]
    if vr == "PN":
        return {"vr": vr, "Value": [{"Alphabetic": str(v)} for v in values]}
    if vr in ("DS", "IS"):
        try:
            return {"vr": vr, "Value": [float(v) if vr == "DS" else int(v) for v in values]}
        except (TypeError, ValueError):
            return {"vr": vr, "Value": [str(v) for v in values]}
    return {"vr": vr, "Value": [str(v) for v in values]}


def as_json(datasets, keywords) -> list:
    out = []
    for ds in datasets:
        item = {}
        for kw in keywords:
            elem = _elem_json(ds, kw)
            if elem is not None:
                tag = f"{ds[kw].tag.group:04X}{ds[kw].tag.element:04X}"
                item[tag] = elem
        if item:
            out.append(item)
    return out


# --------------------------------------------------------------------------
# DICOMweb endpoints
# --------------------------------------------------------------------------


@_app.after_request
def _cors(response):
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Headers"] = "authorization, accept, content-type"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    return response


@_app.get("/echo")
def echo():
    ae = _pacs_ae()
    assoc = ae.associate(ARGS.pacs_host, ARGS.pacs_port, ae_title=ARGS.pacs_aet)
    if not assoc.is_established:
        return jsonify({"ok": False, "message": "association refused"}), 502
    status = assoc.send_c_echo()
    assoc.release()
    return jsonify({"ok": bool(status and status.Status == 0x0000)})


@_app.get("/studies")
def qido_studies():
    ident = _dataset(
        QueryRetrieveLevel="STUDY",
        StudyInstanceUID="",
        StudyDate=request.args.get("StudyDate", ""),
        StudyTime="",
        AccessionNumber=request.args.get("AccessionNumber", ""),
        ModalitiesInStudy=request.args.get("Modality", ""),
        StudyDescription="",
        PatientName=request.args.get("PatientName", ""),
        PatientID=request.args.get("PatientID", ""),
        PatientBirthDate="",
        PatientSex="",
        StudyID="",
        NumberOfStudyRelatedSeries="",
        NumberOfStudyRelatedInstances="",
    )
    limit = int(request.args.get("limit", 200))
    return jsonify(as_json(c_find(ident)[:limit], _STUDY_TAGS))


@_app.get("/studies/<study_uid>/metadata")
def metadata(study_uid: str):
    series_ident = _dataset(
        QueryRetrieveLevel="SERIES",
        StudyInstanceUID=study_uid,
        SeriesInstanceUID="",
        Modality="",
        SeriesDescription="",
        SeriesNumber="",
    )
    instances = []
    for series in c_find(series_ident):
        inst_ident = _dataset(
            QueryRetrieveLevel="INSTANCE",
            StudyInstanceUID=study_uid,
            SeriesInstanceUID=series.SeriesInstanceUID,
            SOPInstanceUID="",
            InstanceNumber="",
        )
        instances.extend(c_find(inst_ident))
    return jsonify(as_json(instances, _INSTANCE_TAGS))


@_app.get("/studies/<study_uid>/series/<series_uid>/instances/<sop_uid>")
def instance(study_uid: str, series_uid: str, sop_uid: str):
    path = os.path.join(RETRIEVE_DIR, f"{sop_uid}.dcm")
    if not os.path.exists(path):
        c_move(study_uid, series_uid)
    if not os.path.exists(path):
        abort(404, description="instance not returned by the PACS")
    with open(path, "rb") as fh:
        return Response(fh.read(), mimetype="application/dicom")


@_app.post("/studies")
def stow():
    payload = request.get_data()
    content_type = request.headers.get("Content-Type", "")
    if "boundary=" not in content_type:
        abort(400, description="expected multipart/related with type=application/dicom")
    boundary = content_type.split("boundary=")[-1].strip('"')
    datasets = []
    for part in payload.split(f"--{boundary}".encode()):
        part = part.strip(b"\r\n")
        if not part or part == b"--":
            continue
        header, _, body = part.partition(b"\r\n\r\n")
        if b"application/dicom" not in header or len(body) < 132:
            continue
        datasets.append(dcmread(io.BytesIO(body), force=True))
    if not datasets:
        abort(400, description="no DICOM objects found in the request")
    sent = c_store(datasets)
    return jsonify([]), (200 if sent == len(datasets) else 409)


if __name__ == "__main__":
    ensure_scp()
    print(f"DIMSE  : {ARGS.pacs_aet} @ {ARGS.pacs_host}:{ARGS.pacs_port}")
    print(f"C-MOVE destination: {ARGS.aet} (local SCP on port {ARGS.scp_port})")
    print(f"DICOMweb: http://localhost:{ARGS.http_port}  -> enter this in the viewer")
    _app.run(host="0.0.0.0", port=ARGS.http_port, threaded=True)
