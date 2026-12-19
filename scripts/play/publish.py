"""Publish the tagged APK companions to Google Play internal testing only."""
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen

HOST = "https://androidpublisher.googleapis.com"
TRACKS = {"mobile": "qa", "tv": "tv:qa"}


def request(method, path, body=None):
    upload = isinstance(body, bytes)
    prefix = "/upload" if upload else ""
    url = f"{HOST}{prefix}/androidpublisher/v3/applications/{path}"
    headers = {"Authorization": "Bearer " + os.environ["PLAY_TOKEN"]}
    if upload:
        headers["Content-Type"] = "application/octet-stream"
    elif body is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(body).encode()
    try:
        with urlopen(Request(url, body, headers, method=method), timeout=180) as response:
            return json.loads(response.read() or b"{}")
    except HTTPError as error:
        raise RuntimeError(f"{method} {path} returned HTTP {error.code}: "
                           f"{error.read(600).decode(errors='replace')}") from error


def publish(flavor, version, data, api=request):
    track = TRACKS[flavor]
    if not re.fullmatch(r"[0-9]+\.[0-9]{1,2}\.[0-9]{1,2}", version):
        raise ValueError("Expected a release version")
    major, minor, patch = map(int, version.split("."))
    code = major * 10000 + minor * 100 + patch
    digest = hashlib.sha256(data).hexdigest()
    edits = f"com.hopefulaspirationsindustries.tunerdaemon.{flavor}/edits"
    edit = edits + "/" + api("POST", edits, {})["id"]
    committed = False
    try:
        target = f"{edit}/tracks/{track}"
        current = api("GET", target)
        releases = current.get("releases", [])
        codes = [int(c) for release in releases for c in release.get("versionCodes", [])]
        if any(c > code for c in codes):
            raise ValueError("A newer internal version already exists")
        if any(r["status"] != "completed" for r in releases):
            raise ValueError("Finish the pending internal release in Play Console first")
        # A previous attempt may have committed one app before the other failed.
        existing = api("GET", edit + "/bundles").get("bundles", [])
        bundle = next((b for b in existing if int(b["versionCode"]) == code), None)
        if bundle is None:
            bundle = api("POST", edit + "/bundles?uploadType=media", data)
        if int(bundle["versionCode"]) != code or bundle["sha256"].lower() != digest:
            raise ValueError("Play version code or bundle checksum mismatch")
        if code in codes:
            print(f"{flavor} {version} already on internal testing")
            return
        release = {"name": version, "versionCodes": [str(code)], "status": "completed"}
        api("PUT", target, {"track": track, "releases": [release]})
        api("POST", edit + ":validate")
        api("POST", edit + ":commit")
        committed = True
        print(f"{flavor} {version} submitted to internal testing")
    finally:
        if not committed:
            try:
                api("DELETE", edit)
            except Exception as error:
                print(f"Could not discard edit: {error}", file=sys.stderr)


def main(version):
    enabled = [f for f in TRACKS if os.getenv(f"PLAY_{f.upper()}_INTERNAL") == "true"]
    if not enabled or not os.getenv("PLAY_TOKEN") or os.getenv("GITHUB_REF") != f"refs/tags/v{version}":
        raise ValueError("Expected an enabled internal track, release tag and Play token")
    for flavor in enabled:
        path = Path(f"dist-aab/tuner-daemon-{flavor}-{version}-release.aab")
        publish(flavor, version, path.read_bytes())


if __name__ == "__main__":
    main(sys.argv[1])
