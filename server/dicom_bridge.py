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

Setup (from the repository root):
    python3 -m pip install -r server/requirements.txt
    python3 server/dicom_bridge.py --pacs-host 127.0.0.1 --pacs-port 4242 --pacs-aet ORTHANC \
                                   --aet WEBVIEWER --scp-port 11114 --http-port 5000 \
                                   --cors-origin http://localhost:5173

Both listeners default to loopback. Then in the viewer: Query dialog -> DICOMweb server =
http://localhost:5000. Read server/README.md before enabling remote access; the HTTP API
requires Basic Auth when bound beyond loopback, and the DIMSE C-STORE listener requires
firewall/VPN restrictions because it has no application-level authentication.

This is a reference implementation: it assumes the PACS has the bridge's AE title
registered as a move destination (Orthanc "DicomModalities", dcm4chee device
"move destinations"). If C-MOVE answers 0xA801 (move destination unknown) either
register it or use a PACS that already provides DICOMweb.
"""

from __future__ import annotations

import argparse
import atexit
import hmac
import ipaddress
import io
import os
import re
import tempfile
import threading
import time
from urllib.parse import urlsplit

from flask import Flask, Response, abort, jsonify, request
from pydicom import dcmread
from pydicom.dataset import Dataset
from pynetdicom import AE, StoragePresentationContexts, evt
from pynetdicom.sop_class import (
    StudyRootQueryRetrieveInformationModelFind,
    StudyRootQueryRetrieveInformationModelMove,
    Verification,
)

# --------------------------------------------------------------------------
# configuration
# --------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="DIMSE <-> DICOMweb bridge")
    parser.add_argument("--pacs-host", default="127.0.0.1")
    parser.add_argument("--pacs-port", type=int, default=4242)
    parser.add_argument("--pacs-aet", default="ORTHANC")
    parser.add_argument("--aet", default="WEBVIEWER", help="AE title of this bridge (must be a registered move destination)")
    parser.add_argument("--scp-host", default="127.0.0.1", help="C-STORE SCP bind address (loopback by default)")
    parser.add_argument("--scp-port", type=int, default=11114, help="port of the local C-STORE SCP used by C-MOVE")
    parser.add_argument("--http-host", default="127.0.0.1", help="HTTP bind address (loopback by default)")
    parser.add_argument("--http-port", type=int, default=5000)
    parser.add_argument("--allow-remote", action="store_true", help="explicitly allow a non-loopback HTTP or DIMSE listener")
    parser.add_argument("--cors-origin", action="append", default=[], metavar="ORIGIN", help="exact browser origin allowed by CORS; repeat as needed ('null' requires Basic Auth)")
    parser.add_argument("--cache-ttl-seconds", type=int, default=900, help="maximum age of retrieved PHI cached on disk (default: 15 minutes)")
    parser.add_argument("--max-request-mb", type=int, default=256, help="maximum STOW request size in MiB")
    parser.add_argument("--auth-user", default=os.environ.get("DICOM_BRIDGE_USERNAME", ""), help="HTTP Basic Auth user (prefer DICOM_BRIDGE_USERNAME environment variable)")
    parser.add_argument("--auth-password", default=os.environ.get("DICOM_BRIDGE_PASSWORD", ""), help="HTTP Basic Auth password (prefer DICOM_BRIDGE_PASSWORD environment variable)")
    return parser


PARSER = build_parser()
ARGS: argparse.Namespace | None = None
RETRIEVE_DIR: str | None = None
_retrieve_temp: tempfile.TemporaryDirectory | None = None
_lock = threading.Lock()
_cache_lock = threading.Lock()
_app = Flask(__name__)
_scp = None
_UID_RE = re.compile(r"^[0-9]+(?:\.[0-9]+)*$")


def is_loopback_bind(host: str) -> bool:
    """Return true only for a localhost or IP loopback listener."""
    if host.strip().lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip()).is_loopback
    except ValueError:
        return False


def _validate_cors_origin(origin: str) -> None:
    if origin == "null":
        return
    parsed = urlsplit(origin)
    if ("*" in origin or parsed.scheme not in {"http", "https"} or not parsed.hostname or
            parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
        raise ValueError(f"invalid CORS origin: {origin!r}; use an exact origin such as https://viewer.example")


def validate_security(args: argparse.Namespace) -> None:
    http_remote = not is_loopback_bind(args.http_host)
    scp_remote = not is_loopback_bind(args.scp_host)
    if (http_remote or scp_remote) and not args.allow_remote:
        raise ValueError("non-loopback listeners require --allow-remote; bind to 127.0.0.1 unless remote access is intentional")
    if http_remote and (not args.auth_user or not args.auth_password):
        raise ValueError("a non-loopback HTTP listener requires --auth-user/--auth-password or DICOM_BRIDGE_USERNAME/DICOM_BRIDGE_PASSWORD")
    if bool(args.auth_user) != bool(args.auth_password):
        raise ValueError("configure both HTTP Basic Auth username and password, or neither")
    if "null" in args.cors_origin and not (args.auth_user and args.auth_password):
        raise ValueError("Origin 'null' is shared by file and sandboxed pages; allowing it requires HTTP Basic Auth")
    if args.cache_ttl_seconds <= 0:
        raise ValueError("--cache-ttl-seconds must be greater than zero")
    if args.max_request_mb <= 0:
        raise ValueError("--max-request-mb must be greater than zero")
    for origin in args.cors_origin:
        _validate_cors_origin(origin)


def configure_runtime(args: argparse.Namespace, cache_dir: str | None = None) -> None:
    """Install validated runtime config and a private, automatically cleaned PHI cache."""
    global ARGS, RETRIEVE_DIR, _retrieve_temp
    validate_security(args)
    ARGS = args
    if cache_dir:
        os.makedirs(cache_dir, mode=0o700, exist_ok=True)
        RETRIEVE_DIR = cache_dir
    else:
        _retrieve_temp = tempfile.TemporaryDirectory(prefix="dicom-bridge-")
        RETRIEVE_DIR = _retrieve_temp.name
        os.chmod(RETRIEVE_DIR, 0o700)
        atexit.register(_retrieve_temp.cleanup)
    _app.config["MAX_CONTENT_LENGTH"] = args.max_request_mb * 1024 * 1024


def _uid_cache_path(uid: str) -> str:
    if not isinstance(uid, str) or len(uid) > 64 or not _UID_RE.fullmatch(uid):
        raise ValueError("invalid DICOM UID")
    if RETRIEVE_DIR is None:
        raise RuntimeError("the DICOM bridge runtime has not been configured")
    return os.path.join(RETRIEVE_DIR, f"{uid}.dcm")


def _prune_retrieve_cache(now: float | None = None) -> None:
    if RETRIEVE_DIR is None or ARGS is None:
        return
    cutoff = (time.time() if now is None else now) - ARGS.cache_ttl_seconds
    with _cache_lock:
        try:
            entries = os.scandir(RETRIEVE_DIR)
        except FileNotFoundError:
            return
        with entries:
            for entry in entries:
                try:
                    if entry.is_file(follow_symlinks=False) and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                        os.unlink(entry.path)
                except OSError:
                    continue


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
    try:
        path = _uid_cache_path(str(ds.SOPInstanceUID).strip())
    except (AttributeError, ValueError):
        return 0xA900  # Dataset does not match the expected SOP identity requirements.
    _prune_retrieve_cache()
    try:
        with _cache_lock:
            try:
                ds.save_as(path, enforce_file_format=True)
            except TypeError:  # pydicom < 3
                ds.save_as(path, write_like_original=False)
    except Exception:
        return 0xC210
    return 0x0000


def ensure_scp():
    """Local C-STORE SCP that receives the instances pushed back by C-MOVE."""
    global _scp
    with _lock:
        if _scp is None:
            ae = AE(aet=ARGS.aet)
            for uid in StoragePresentationContexts:
                ae.add_supported_context(uid)
            _scp = ae.start_server((ARGS.scp_host, ARGS.scp_port), block=False, evt_handlers=[(evt.EVT_C_STORE, _on_c_store)])
    return _scp


def c_move(study_uid: str, series_uid: str = "") -> int:
    """Ask the PACS to push instances to this bridge. Returns the number received."""
    _uid_cache_path(study_uid)
    if series_uid:
        _uid_cache_path(series_uid)
    if RETRIEVE_DIR is None:
        raise RuntimeError("the DICOM bridge runtime has not been configured")
    _prune_retrieve_cache()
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


@_app.before_request
def _authenticate():
    if request.method == "OPTIONS" or ARGS is None:
        return None  # CORS preflight carries no Authorization header.
    if ARGS.auth_user:
        auth = request.authorization
        user = auth.username if auth and auth.username else ""
        password = auth.password if auth and auth.password else ""
        user_ok = hmac.compare_digest(user.encode("utf-8"), ARGS.auth_user.encode("utf-8"))
        password_ok = hmac.compare_digest(password.encode("utf-8"), ARGS.auth_password.encode("utf-8"))
        if not (user_ok and password_ok):
            response = jsonify({"error": "HTTP Basic Auth required"})
            response.headers["WWW-Authenticate"] = 'Basic realm="DICOM bridge"'
            return response, 401
    _prune_retrieve_cache()
    return None


@_app.after_request
def _cors(response):
    origin = request.headers.get("Origin")
    if origin:
        response.vary.add("Origin")
    allowed = {configured.rstrip("/") if configured != "null" else configured for configured in ARGS.cors_origin} if ARGS else set()
    if origin and origin in allowed:
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Access-Control-Allow-Headers"] = "authorization, accept, content-type"
        response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        response.headers["Access-Control-Max-Age"] = "600"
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
    try:
        limit = max(1, min(int(request.args.get("limit", 200)), 1000))
    except ValueError:
        abort(400, description="limit must be an integer")
    return jsonify(as_json(c_find(ident)[:limit], _STUDY_TAGS))


@_app.get("/studies/<study_uid>/metadata")
def metadata(study_uid: str):
    try:
        _uid_cache_path(study_uid)
    except ValueError as exc:
        abort(400, description=str(exc))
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
    try:
        _uid_cache_path(study_uid)
        _uid_cache_path(series_uid)
        path = _uid_cache_path(sop_uid)
    except ValueError as exc:
        abort(400, description=str(exc))
    _prune_retrieve_cache()
    if not os.path.exists(path):
        c_move(study_uid, series_uid)
    if not os.path.exists(path):
        abort(404, description="instance not returned by the PACS")
    os.utime(path, None)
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


def main(argv: list[str] | None = None) -> None:
    args = PARSER.parse_args(argv)
    try:
        configure_runtime(args)
    except ValueError as exc:
        PARSER.error(str(exc))
    ensure_scp()
    print(f"DIMSE  : {args.pacs_aet} @ {args.pacs_host}:{args.pacs_port}")
    print(f"C-MOVE destination: {args.aet} @ {args.scp_host}:{args.scp_port}")
    print(f"DICOMweb: http://{args.http_host}:{args.http_port}  -> enter this in the viewer")
    if args.auth_user:
        print("HTTP Basic Auth is enabled.")
    print(f"Retrieved PHI is cached in a private temp directory and pruned after {args.cache_ttl_seconds} seconds.")
    _app.run(host=args.http_host, port=args.http_port, threaded=True)


if __name__ == "__main__":
    main()
