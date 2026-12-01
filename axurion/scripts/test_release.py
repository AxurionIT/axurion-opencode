"""Local, network-free tests: python3 -B -m unittest discover -s axurion/scripts -v."""

import io
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import release


class ReleaseTest(unittest.TestCase):
    def test_stable_semver_ignores_drafts_prereleases_and_other_majors(self):
        def item(tag, draft=False, prerelease=False):
            return {"tag_name": tag, "draft": draft, "prerelease": prerelease}

        pages = [[item("v2.9.4"), item("v2.10.1"), item("v2.99.0", draft=True), item("v2.99.1", prerelease=True)],
                 [item("v2.99.0-beta.1"), item("v3.0.0"), item("v2.01.0"), item("axurion-v2.4.2")]]
        self.assertEqual(release.stable_releases(pages), ["v2.9.4", "v2.10.1"])
        self.assertEqual(release.stable_releases(pages, "axurion-"), ["v2.4.2"])
        for value in ("2.4.2", "v2.4.2\n", "v2.4.2;touch malware", "v2.4.2+build", "v2.4.2-rc.0"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                release.stable_version(value)

    def test_manual_default_cannot_publish_even_when_enabled(self):
        with patch.dict(os.environ, {"AXURION_AUTO_RELEASE": "1"}, clear=True):
            self.assertFalse(release.publish_requested("workflow_dispatch"))
            self.assertTrue(release.publish_requested("schedule"))

    def test_publish_requires_both_opt_in_and_implicit_latest(self):
        with patch.dict(os.environ, {"INPUT_PUBLISH": "true"}, clear=True), self.assertRaises(ValueError):
            release.publish_requested("workflow_dispatch")
        with patch.dict(os.environ, {"INPUT_PUBLISH": "true", "AXURION_AUTO_RELEASE": "1",
                                     "INPUT_VERSION": "v2.4.2"}, clear=True), self.assertRaises(ValueError):
            release.publish_requested("workflow_dispatch")

    def test_publish_resumes_matching_tag_and_uses_release_token(self):
        sha = "a" * 40
        ref = "refs/tags/axurion-v2.4.3"
        calls = []

        def run(*args, **kwargs):
            calls.append((args, kwargs))
            if args[:3] == ("gh", "release", "view"):
                return b'{"databaseId": 123, "isDraft": true}'
            return b""

        def api(endpoint, *args):
            if "/releases?" in endpoint or "/assets?" in endpoint:
                return []
            return {"object": {"sha": sha}}

        env = {"SOURCE_SHA": sha, "AXURION_RELEASE_TOKEN": "dedicated", "GH_TOKEN": "actions"}
        with patch.dict(os.environ, env, clear=True), patch.object(release, "context", return_value=("schedule", sha)), \
             patch.object(release, "publish_requested", return_value=True), \
             patch.object(release, "source_inputs", return_value=("v2.4.3", sha)), \
             patch.object(release, "download_artifact", side_effect=lambda work, assets, control: assets.mkdir()), \
             patch.object(release, "pinned_patch"), patch.object(release, "build_source", return_value=sha), \
             patch.object(release, "current_branch"), patch.object(release, "releases", side_effect=[["v2.4.3"], []]), \
             patch.object(release, "upstream_sha", return_value=sha), patch.object(release, "api", side_effect=api), \
             patch.object(release, "git", return_value=f"{sha}\t{ref}\n".encode()), patch.object(release, "run", side_effect=run):
            release.publish()
        writes = [(args, kwargs) for args, kwargs in calls if args[:2] == ("gh", "release") and args[2] in {"create", "upload", "edit"}]
        self.assertEqual(len(writes), 3)
        self.assertTrue(all(kwargs.get("env", {}).get("GH_TOKEN") == "dedicated" for _, kwargs in writes))
        self.assertFalse(any(args and args[0] == "git" for args, _ in calls))
        with patch.dict(os.environ, env, clear=True), patch.object(release, "context", return_value=("schedule", sha)), \
             patch.object(release, "publish_requested", return_value=True), \
             patch.object(release, "source_inputs", return_value=("v2.4.3", sha)), \
             patch.object(release, "download_artifact", side_effect=lambda work, assets, control: assets.mkdir()), \
             patch.object(release, "pinned_patch"), patch.object(release, "build_source", return_value=sha), \
             patch.object(release, "current_branch"), patch.object(release, "releases", side_effect=[["v2.4.3"], []]), \
             patch.object(release, "upstream_sha", return_value=sha), patch.object(release, "api", side_effect=api), \
             patch.object(release, "git", return_value=f"{'b' * 40}\t{ref}\n".encode()), \
             self.assertRaisesRegex(ValueError, "different commit"):
            release.publish()

    def test_patch_is_strict_and_scope_is_exact(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            release.git("init", "-q", cwd=root)
            extra = "README.md"
            for file in (*release.PATCH_PATHS, extra):
                path = root / file
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("before\n", encoding="utf-8")
            release.git("add", ".", cwd=root)
            # Use a synthetic commit object without creating or modifying a local branch.
            date = "1700000000 +0000"
            env = {**os.environ, **{f"GIT_{role}_{key}": value for role in ("AUTHOR", "COMMITTER")
                                   for key, value in {"NAME": "Test", "EMAIL": "ci@example.test", "DATE": date}.items()}}
            head = release.git("commit-tree", release.git("write-tree", cwd=root).decode().strip(), cwd=root,
                               env=env, data=b"synthetic base\n").decode().strip()

            def make_diff(*files):
                return "".join(f"diff --git a/{p} b/{p}\n--- a/{p}\n+++ b/{p}\n@@ -1 +1 @@\n-before\n+after\n"
                               for p in files).encode()

            files = sorted(release.PATCH_PATHS)
            valid = make_diff(*files)
            for diff in (make_diff(files[0]), make_diff(*files, extra), valid + make_diff(files[0])):
                with self.assertRaisesRegex(ValueError, "approved TUI"):
                    release.apply_and_commit(root, head, diff)
            with self.assertRaises(release.subprocess.CalledProcessError):
                release.apply_and_commit(root, head, valid.replace(b"-before", b"-conflict"))
            self.assertEqual((root / files[0]).read_text(), "before\n")
            commit = release.apply_and_commit(root, head, valid)
            self.assertEqual(release.git("show", "-s", "--format=%P", commit, cwd=root).decode().strip(), head)
            self.assertEqual(release.git("show", f"{commit}:{files[0]}", cwd=root), b"after\n")
            release.git("read-tree", "--reset", "-u", head, cwd=root)
            self.assertEqual(release.apply_and_commit(root, head, valid), commit)

    def test_artifact_requires_exact_members_and_matching_checksums(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in release.filenames().values():
                (root / name).write_bytes(b"asset")
            (root / "SHA256SUMS").write_text(release.checksum_text(root), encoding="ascii")
            release.verify_assets(root)
            (root / "axurion-opencode-linux-x64-baseline-musl.tar.gz").write_bytes(b"wrong")
            with self.assertRaisesRegex(ValueError, "checksum"):
                release.verify_assets(root)
            fake = io.BytesIO()
            with zipfile.ZipFile(fake, "w") as directory:
                directory.writestr("../escape", "bad")
            with self.assertRaisesRegex(ValueError, "unexpected"):
                release.unpack_artifact(fake, root)


if __name__ == "__main__":
    unittest.main()
