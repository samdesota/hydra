#!/usr/bin/env python3
"""Publish the draft GitHub Release for a pushed tag, with a fresh Sparkle feed.

Runs in .github/workflows/release.yml, from a checkout of the tag. Hydra was built,
signed and notarized elsewhere (tools/release.py); nothing here can sign. Any
mismatch stops before the release becomes public."""
import argparse
import base64
import datetime
from email.utils import format_datetime
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import quote
from xml.sax.saxutils import escape, quoteattr

CONFIG = Path(__file__).resolve().parents[1] / "config/release.json"
MANIFEST, APPCAST, DMG = "release.json", "appcast.xml", "Hydra.dmg"
# DER prefix that turns a raw Ed25519 public key into the form OpenSSL reads.
ED25519_DER = bytes.fromhex("302a300506032b6570032100")


def command(*args):
    done = subprocess.run([str(arg) for arg in args], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if done.returncode:
        raise RuntimeError(f"{' '.join(map(str, args[:3]))} failed: {done.stderr.strip()[:500]}")
    return done.stdout


class GitHub:
    def __init__(self, repository):
        self.repository = repository

    def releases(self):
        """Every release, drafts included, as the API describes it."""
        listed = command("gh", "api", "--paginate", f"repos/{self.repository}/releases?per_page=100",
                         "--jq", ".[] | {tag_name, draft, prerelease, body, published_at, "
                                 "assets: [.assets[].name]} | tojson")
        return [json.loads(line) for line in listed.splitlines()]

    def download(self, tag, names, directory):
        patterns = [part for name in names for part in ("--pattern", name)]
        command("gh", "release", "download", tag, "--repo", self.repository, "--dir", directory, *patterns)

    def upload(self, tag, path):
        command("gh", "release", "upload", tag, "--repo", self.repository, "--clobber", path)

    def publish(self, tag):
        command("gh", "release", "edit", tag, "--repo", self.repository, "--draft=false", "--latest")


def find_draft(releases, tag):
    found = [release for release in releases if release["tag_name"] == tag]
    if len(found) != 1:
        raise RuntimeError(f"Expected one draft release for {tag}, found {len(found)}; run hydra.py release first")
    if not found[0]["draft"]:
        raise RuntimeError(f"{tag} is already published")
    return found[0]


def check_manifest(manifest, tag, commit):
    if manifest["commit"] != commit:
        raise RuntimeError(f"{MANIFEST} is for commit {manifest['commit'][:12]}, but {tag} is {commit[:12]}")
    if "v" + manifest["version"] != tag:
        raise RuntimeError(f"{MANIFEST} is for version {manifest['version']}, not {tag}")
    if manifest["dmg"]["name"] != DMG:
        raise RuntimeError(f"The DMG must be called {DMG}, because download links depend on it")


def check_file(path, described):
    """Compare a download with what the release script recorded."""
    if path.stat().st_size != described["size"]:
        raise RuntimeError(f"{path.name} is {path.stat().st_size} bytes, not {described['size']}")
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    if digest.hexdigest() != described["sha256"]:
        raise RuntimeError(f"{path.name} does not match its SHA-256 in {MANIFEST}")


def check_signature(path, signature, public_key):
    """Installed copies refuse an update that fails this same check."""
    with tempfile.TemporaryDirectory() as temp:
        key, raw = Path(temp, "key.der"), Path(temp, "signature")
        key.write_bytes(ED25519_DER + base64.b64decode(public_key, validate=True))
        raw.write_bytes(base64.b64decode(signature, validate=True))
        try:
            command("openssl", "pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", key,
                    "-rawin", "-in", path, "-sigfile", raw)
        except RuntimeError as error:
            raise RuntimeError(f"{path.name} is not signed by sparkle_public_key ({error})") from None


def check_newest(manifest, earlier):
    """Sparkle compares build numbers, so a lower one would never be offered."""
    for old in earlier:
        if int(manifest["build"]) <= int(old["build"]):
            raise RuntimeError(f"Build {manifest['build']} is not newer than {old['version']} (build {old['build']})")


def item(repository, manifest, notes, published):
    update = manifest["update"]
    url = f"https://github.com/{repository}/releases/download/v{manifest['version']}/{quote(update['name'])}"
    notes = (notes or "").replace("]]>", "]]]]><![CDATA[>")
    return f"""    <item>
      <title>Hydra {escape(manifest['version'])}</title>
      <pubDate>{format_datetime(published)}</pubDate>
      <sparkle:version>{escape(manifest['build'])}</sparkle:version>
      <sparkle:shortVersionString>{escape(manifest['version'])}</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>{escape(manifest['minimum_macos'])}</sparkle:minimumSystemVersion>
      <sparkle:hardwareRequirements>{escape(manifest['architecture'])}</sparkle:hardwareRequirements>
      <description sparkle:format="markdown"><![CDATA[{notes}]]></description>
      <enclosure url={quoteattr(url)} length="{int(update['size'])}" type="application/octet-stream" sparkle:edSignature={quoteattr(update['sparkle_signature'])}/>
    </item>
"""


def appcast(repository, entries):
    """entries: (manifest, notes, publication time), in any order."""
    ordered = sorted(entries, key=lambda entry: int(entry[0]["build"]), reverse=True)
    return ('<?xml version="1.0" encoding="utf-8"?>\n'
            '<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">\n'
            "  <channel>\n    <title>Hydra</title>\n" +
            "".join(item(repository, *entry) for entry in ordered) + "  </channel>\n</rss>\n")


def published(github, releases, directory):
    """Manifests of the releases that are already public."""
    for release in releases:
        if release["draft"] or release["prerelease"]:
            continue
        tag = release["tag_name"]
        if MANIFEST not in release["assets"]:
            print(f"Leaving {tag} out of the feed: it has no {MANIFEST}")
            continue
        target = directory / tag
        github.download(tag, [MANIFEST], target)
        time = datetime.datetime.fromisoformat(release["published_at"].replace("Z", "+00:00"))
        yield json.loads((target / MANIFEST).read_text()), release["body"], time


def publish(github, tag, commit, public_key, directory):
    releases = github.releases()
    draft = find_draft(releases, tag)
    files = directory / "draft"
    if MANIFEST not in draft["assets"]:
        raise RuntimeError(f"The draft for {tag} has no {MANIFEST}")
    github.download(tag, [MANIFEST], files)
    manifest = json.loads((files / MANIFEST).read_text())
    check_manifest(manifest, tag, commit)
    parts = (manifest["dmg"], manifest["update"])
    github.download(tag, [part["name"] for part in parts], files)
    for part in parts:
        check_file(files / part["name"], part)
    check_signature(files / manifest["update"]["name"], manifest["update"]["sparkle_signature"], public_key)
    earlier = list(published(github, releases, directory / "earlier"))
    check_newest(manifest, [entry[0] for entry in earlier])
    now = datetime.datetime.now(datetime.timezone.utc)
    feed = directory / APPCAST
    feed.write_text(appcast(github.repository, [(manifest, draft["body"], now), *earlier]), encoding="utf-8")
    # Last, so releases/latest never names a release without a feed.
    github.upload(tag, feed)
    github.publish(tag)
    print(f"Published {tag} (build {manifest['build']}); the feed lists {len(earlier) + 1} release(s)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    tag = parser.parse_args().tag
    config = json.loads(CONFIG.read_text())
    commit = command("git", "rev-parse", "HEAD").strip()
    with tempfile.TemporaryDirectory() as temp:
        publish(GitHub(config["repository"]), tag, commit, config["sparkle_public_key"], Path(temp))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, KeyError, ValueError) as error:
        print(f"::error::Not published: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(1)
