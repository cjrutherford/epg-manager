import hashlib
import unittest
from unittest.mock import Mock, patch
import publish


class PlayTest(unittest.TestCase):
    bundle = {"versionCode": 1002, "sha256": hashlib.sha256(b"test").hexdigest()}

    def test_internal_only(self):
        for flavor, track in [("mobile", "qa"), ("tv", "tv:qa")]:
            api = Mock(side_effect=[{"id": "7"}, {}, {}, self.bundle, {}, {}, {}])
            publish.publish(flavor, "0.10.2", b"test", api)
            edit = f"com.hopefulaspirationsindustries.tunerdeamon.{flavor}/edits/7"
            calls = [c.args for c in api.call_args_list]
            self.assertEqual(calls[3], ("POST", edit + "/bundles?uploadType=media", b"test"))
            self.assertEqual(calls[4][:2], ("PUT", edit + "/tracks/" + track))
            self.assertEqual(calls[4][2]["releases"][0]["versionCodes"], ["1002"])
            self.assertEqual(calls[5:], [("POST", edit + ":validate"), ("POST", edit + ":commit")])

    def test_retry_skips_identical_bundle(self):
        release = {"status": "completed", "versionCodes": ["1002"]}
        api = Mock(side_effect=[{"id": "1"}, {"releases": [release]}, {"bundles": [self.bundle]}, {}])
        publish.publish("mobile", "0.10.2", b"test", api)
        self.assertEqual([c.args[0] for c in api.call_args_list], ["POST", "GET", "GET", "DELETE"])

    def test_abort_without_commit(self):
        for responses in [
            [{"releases": [{"status": "completed", "versionCodes": ["1003"]}]}],
            [{"releases": [{"status": "draft"}]}],
            [{}, {}, dict(self.bundle, sha256="incorrect")],
            [{}, {}, dict(self.bundle, versionCode=1001)],
            [{}, {}, self.bundle, {}, RuntimeError("validation failed")],
        ]:
            api = Mock(side_effect=[{"id": "1"}, *responses, {}])
            with self.assertRaises((ValueError, RuntimeError)):
                publish.publish("mobile", "0.10.2", b"test", api)
            self.assertEqual(api.call_args.args[0], "DELETE")
            self.assertFalse(any(c.args[1].endswith(":commit") for c in api.call_args_list))

    @patch.dict("os.environ", {"PLAY_TOKEN": "test", "GITHUB_REF": "refs/tags/v0.10.2"}, clear=True)
    def test_opt_in_and_tag(self):
        with self.assertRaises(ValueError):
            publish.main("0.10.2")
        with patch.dict("os.environ", {"PLAY_TV_INTERNAL": "true"}), \
                patch("publish.Path.read_bytes", return_value=b"test"), patch("publish.publish") as send:
            with self.assertRaises(ValueError):
                publish.main("0.10.1")
            publish.main("0.10.2")
            send.assert_called_once_with("tv", "0.10.2", b"test")
