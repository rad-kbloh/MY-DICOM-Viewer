"""Unit tests for bridge bind safety, access controls, UID paths, and PHI cache expiry."""
import importlib.util
import os
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("dicom_bridge", ROOT / "server" / "dicom_bridge.py")
bridge = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(bridge)


class BridgeSafetyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="dicom-bridge-test-")
        self.addCleanup(self.temp.cleanup)
        self.args = bridge.PARSER.parse_args([])
        self.args.http_host = "127.0.0.1"
        self.args.scp_host = "127.0.0.1"
        self.args.auth_user = ""
        self.args.auth_password = ""
        self.args.cors_origin = []
        bridge.configure_runtime(self.args, self.temp.name)

    def test_loopback_detection_and_safe_default_binds(self):
        self.assertTrue(bridge.is_loopback_bind("127.0.0.1"))
        self.assertTrue(bridge.is_loopback_bind("::1"))
        self.assertTrue(bridge.is_loopback_bind("localhost"))
        self.assertFalse(bridge.is_loopback_bind("0.0.0.0"))
        self.assertFalse(bridge.is_loopback_bind("192.168.1.20"))
        self.assertEqual(self.args.http_host, "127.0.0.1")
        self.assertEqual(self.args.scp_host, "127.0.0.1")

    def test_remote_bind_requires_opt_in_and_http_credentials(self):
        self.args.http_host = "0.0.0.0"
        with self.assertRaisesRegex(ValueError, "--allow-remote"):
            bridge.validate_security(self.args)
        self.args.allow_remote = True
        with self.assertRaisesRegex(ValueError, "HTTP listener requires"):
            bridge.validate_security(self.args)
        self.args.auth_user = "viewer"
        self.args.auth_password = "secret"
        bridge.validate_security(self.args)

    def test_remote_scp_requires_explicit_opt_in(self):
        self.args.scp_host = "192.168.1.50"
        with self.assertRaisesRegex(ValueError, "--allow-remote"):
            bridge.validate_security(self.args)
        self.args.allow_remote = True
        bridge.validate_security(self.args)

    def test_null_origin_requires_basic_auth(self):
        self.args.cors_origin = ["null"]
        with self.assertRaisesRegex(ValueError, "shared by file and sandboxed pages"):
            bridge.validate_security(self.args)
        self.args.auth_user = "viewer"
        self.args.auth_password = "secret"
        bridge.validate_security(self.args)

    def test_cors_is_exact_and_preflight_does_not_need_basic_auth(self):
        self.args.auth_user = "viewer"
        self.args.auth_password = "secret"
        self.args.cors_origin = ["https://viewer.example", "null"]
        bridge.configure_runtime(self.args, self.temp.name)
        client = bridge._app.test_client()

        preflight = client.options(
            "/studies",
            headers={"Origin": "https://viewer.example", "Access-Control-Request-Method": "GET"},
        )
        self.assertEqual(preflight.status_code, 200)
        self.assertEqual(preflight.headers.get("Access-Control-Allow-Origin"), "https://viewer.example")
        self.assertIn("Origin", preflight.headers.get("Vary", ""))

        denied = client.get("/not-a-route", headers={"Origin": "https://attacker.example"})
        self.assertEqual(denied.status_code, 401)
        self.assertIsNone(denied.headers.get("Access-Control-Allow-Origin"))
        self.assertEqual(denied.headers.get("WWW-Authenticate"), 'Basic realm="DICOM bridge"')

        allowed = client.get(
            "/not-a-route",
            headers={"Origin": "https://viewer.example"},
            auth=("viewer", "secret"),
        )
        self.assertEqual(allowed.status_code, 404)
        self.assertEqual(allowed.headers.get("Access-Control-Allow-Origin"), "https://viewer.example")

    def test_uid_paths_reject_traversal_and_cache_expires(self):
        path = bridge._uid_cache_path("1.2.840.10008.1.2.3")
        self.assertEqual(os.path.basename(path), "1.2.840.10008.1.2.3.dcm")
        for bad in ("../../etc/passwd", "1.2/../../x", "", "a" * 65):
            with self.subTest(uid=bad), self.assertRaises(ValueError):
                bridge._uid_cache_path(bad)

        stale = bridge._uid_cache_path("1.2.3.4")
        fresh = bridge._uid_cache_path("1.2.3.5")
        Path(stale).write_bytes(b"old PHI")
        Path(fresh).write_bytes(b"recent PHI")
        now = time.time()
        os.utime(stale, (now - self.args.cache_ttl_seconds - 1, now - self.args.cache_ttl_seconds - 1))
        bridge._prune_retrieve_cache(now)
        self.assertFalse(os.path.exists(stale))
        self.assertTrue(os.path.exists(fresh))

    def test_c_store_rejects_missing_uid_and_writes_valid_uid_safely(self):
        missing = SimpleNamespace(dataset=Dataset(), file_meta=FileMetaDataset())
        self.assertEqual(bridge._on_c_store(missing), 0xA900)

        sop_uid = "1.2.826.0.1.3680043.9.7433.999"
        dataset = Dataset()
        dataset.SOPClassUID = CTImageStorage
        dataset.SOPInstanceUID = sop_uid
        file_meta = FileMetaDataset()
        file_meta.MediaStorageSOPClassUID = CTImageStorage
        file_meta.MediaStorageSOPInstanceUID = sop_uid
        file_meta.TransferSyntaxUID = ExplicitVRLittleEndian
        self.assertEqual(bridge._on_c_store(SimpleNamespace(dataset=dataset, file_meta=file_meta)), 0x0000)
        self.assertTrue(os.path.isfile(bridge._uid_cache_path(sop_uid)))


if __name__ == "__main__":
    unittest.main()
