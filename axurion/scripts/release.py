#!/usr/bin/env python3
"""Axurion-only GitHub release pipeline. No dependencies outside Git, gh and Python."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import zipfile

FORK = "AxurionIT/axurion-opencode"
FORK_ID = "1476111619"
BRANCH = "axurion-v2"
UPSTREAM = "anomalyco/opencode"
PATCH = "axurion/branding.patch"
PATCH_PATHS = frozenset({
    "packages/tui/src/component/logo.tsx", "packages/tui/src/routes/home.tsx",
    "packages/tui/src/context/theme.tsx", "packages/tui/src/mini/theme.ts",
    "packages/tui/test/context/theme.test.tsx", "packages/tui/test/mini/theme.test.ts",
})
SOURCE = Path("upstream-source")
ASSETS = Path("release-assets")
TARGETS = (
    "darwin-arm64", "darwin-x64", "darwin-x64-baseline",
    "linux-arm64", "linux-arm64-musl", "linux-x64", "linux-x64-musl",
    "linux-x64-baseline", "linux-x64-baseline-musl",
    "windows-arm64", "windows-x64", "windows-x64-baseline",
)
STABLE = re.compile(r"v2\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})", re.ASCII)
SHA = re.compile(r"[0-9a-f]{40}", re.ASCII)
DIGEST = re.compile(r"[0-9a-f]{64}", re.ASCII)
ASSET_LIMIT = 2 * 1024**3  # GitHub Releases per-file limit.
ARTIFACT_LIMIT = 2 * 1024**3  # Pipeline budget; v2.4.2 upstream CLI archives total about 1.52 GB.


def require(condition, message):
    if not condition:
        raise ValueError(message)


def run(*args, cwd=None, env=None, data=None, capture=True):
    return subprocess.run(args, cwd=cwd, env=env, input=data, check=True,
                          stdout=subprocess.PIPE if capture else None).stdout


def git(*args, cwd=None, env=None, data=None):
    return run("git", *args, cwd=cwd, env=env, data=data)


def api(endpoint, *args):
    return json.loads(run("gh", "api", "--hostname", "github.com", *args, endpoint))


def stable_version(tag):
    match = STABLE.fullmatch(tag)
    require(match, "Expected a stable upstream tag in the form v2.X.Y")
    return tuple(map(int, match.groups()))


def stable_releases(pages, prefix=""):
    require(isinstance(pages, list), "Unexpected releases API response")
    tags = []
    for page in pages:
        require(isinstance(page, list), "Unexpected releases API page")
        for item in page:
            tag = item["tag_name"].removeprefix(prefix) if item["tag_name"].startswith(prefix) else ""
            if not item["draft"] and not item["prerelease"] and STABLE.fullmatch(tag):
                tags.append(tag)
    return sorted(tags, key=stable_version)


def releases(repo, prefix=""):
    return stable_releases(api(f"repos/{repo}/releases?per_page=100", "--paginate", "--slurp"), prefix)


def upstream_sha(tag):
    stable_version(tag)
    obj = api(f"repos/{UPSTREAM}/git/ref/tags/{tag}")["object"]
    for _ in range(5):
        sha = obj["sha"]
        require(SHA.fullmatch(sha), "Invalid upstream Git SHA")
        if obj["type"] == "commit":
            return sha
        require(obj["type"] == "tag", "Upstream tag does not point to a commit")
        obj = api(f"repos/{UPSTREAM}/git/tags/{sha}")["object"]
    raise ValueError("Too many annotated tag indirections")


def context():
    require(os.environ["GITHUB_SERVER_URL"] == "https://github.com", "Only github.com is supported")
    require(os.environ["GITHUB_REPOSITORY"].casefold() == FORK.casefold(), "Unexpected repository")
    require(os.environ["GITHUB_REPOSITORY_ID"] == FORK_ID, "Unexpected repository ID")
    require(os.environ["GITHUB_REF"] == f"refs/heads/{BRANCH}", "Unexpected branch")
    sha = os.environ["GITHUB_SHA"]
    require(SHA.fullmatch(sha) and git("rev-parse", "HEAD").decode().strip() == sha, "Unexpected checkout")
    event = os.environ["GITHUB_EVENT_NAME"]
    require(event in {"workflow_dispatch", "schedule"}, "Unexpected trigger")
    return event, sha


def publish_requested(event):
    requested = os.environ.get("INPUT_PUBLISH", "")
    require(requested in {"", "true", "false"}, "Invalid publish input")
    effective = event == "schedule" or requested == "true"
    if effective:
        require(os.environ.get("AXURION_AUTO_RELEASE") == "1", "Publishing is not enabled")
        require(not os.environ.get("INPUT_VERSION"), "A publication must select the newest stable release")
    return effective


def current_branch(control):
    repo = api(f"repos/{FORK}")
    require(str(repo["id"]) == FORK_ID and repo["full_name"].casefold() == FORK.casefold()
            and repo["default_branch"] == BRANCH, "Wrong fork or default branch")
    require(api(f"repos/{FORK}/git/ref/heads/{BRANCH}")["object"]["sha"] == control,
            "The control branch moved; run again from the new head")


def output(**values):
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as file:
        for key, value in values.items():
            print(f"{key}={value}", file=file)


def plan():
    event, control = context()
    current_branch(control)
    publish = publish_requested(event)
    upstream = releases(UPSTREAM)
    require(upstream, "No stable upstream 2.x releases found")
    tag = os.environ.get("INPUT_VERSION") or upstream[-1]
    stable_version(tag)
    require(tag in upstream, "The requested tag is not a published stable upstream release")
    fork = releases(FORK, "axurion-")
    newer = not fork or stable_version(tag) > stable_version(fork[-1])
    sha = upstream_sha(tag)
    print(f"Upstream: {tag} ({sha}); current fork: {fork[-1] if fork else 'none'}; publish: {publish}")
    # Dry-runs can rebuild any available stable release, including the current one.
    output(tag=tag, upstream_sha=sha, publish=str(publish and newer).lower(), build=str(not publish or newer).lower())


def source_inputs():
    tag, sha = os.environ["UPSTREAM_TAG"], os.environ["UPSTREAM_SHA"]
    stable_version(tag)
    require(SHA.fullmatch(sha), "Invalid planned upstream SHA")
    return tag, sha


def build_source(destination, tag, upstream, patch, *, full=False):
    # Fail closed if upstream moves the release tag after plan. Do not merge our control branch into its tree.
    git("init", "-q", str(destination))
    git("remote", "add", "upstream", f"https://github.com/{UPSTREAM}.git", cwd=destination)
    if full:
        # A non-shallow graph is required to push a descendant to the fork. Fetch file contents lazily.
        git("config", "remote.upstream.promisor", "true", cwd=destination)
        git("config", "remote.upstream.partialclonefilter", "blob:none", cwd=destination)
        git("fetch", "--no-tags", "--filter=blob:none", "upstream", f"refs/tags/{tag}", cwd=destination)
        git("sparse-checkout", "set", "--no-cone", *(f"/{p}" for p in sorted(PATCH_PATHS)), cwd=destination)
    else:
        git("fetch", "--no-tags", "--depth=1", "upstream", f"refs/tags/{tag}", cwd=destination)
    require(git("rev-parse", "FETCH_HEAD^{commit}", cwd=destination).decode().strip() == upstream,
            "Upstream Git tag no longer matches the planned commit")
    git("-c", "core.hooksPath=/dev/null", "checkout", "--detach", upstream, cwd=destination)
    return apply_and_commit(destination, upstream, patch)


def apply_and_commit(destination, upstream, patch):
    require(patch.startswith(b"diff --git "), "Branding patch must be a Git unified diff")
    files = git("apply", "--numstat", "-z", "-", cwd=destination, data=patch).split(b"\0")[:-1]
    require(len(files) == len(PATCH_PATHS) and
            {file.split(b"\t", 2)[-1] for file in files} == {p.encode() for p in PATCH_PATHS} and
            all(re.match(rb"[0-9]+\t[0-9]+\t", file) for file in files),
            "Branding patch must contain exactly one textual diff for each approved TUI file")
    options = ("--index", "--whitespace=error-all", "-")
    git("apply", "--check", *options, cwd=destination, data=patch)
    git("apply", *options, cwd=destination, data=patch)
    entries = git("diff", "--cached", "--raw", "--no-renames", "-z", upstream, cwd=destination).split(b"\0")[:-1]
    require(len(entries) > 0 and len(entries) % 2 == 0, "Expected a non-empty staged patch")
    paths = set()
    for metadata, path in zip(entries[::2], entries[1::2], strict=True):
        fields = metadata.split()
        require(fields[0:2] == [b":100644", b"100644"] and fields[4:] == [b"M"],
                "Branding patch can only edit existing regular files without changing their mode")
        paths.add(path.decode("utf-8"))
    require(paths == PATCH_PATHS, "Branding patch must modify exactly the approved TUI files")
    tree = git("write-tree", cwd=destination).decode().strip()
    # Stable author/committer metadata lets the privileged job independently recreate the exact built commit.
    date = git("show", "-s", "--format=%ct", upstream, cwd=destination).decode().strip() + " +0000"
    identity = {"NAME": "Axurion Release", "EMAIL": "actions@users.noreply.github.com", "DATE": date}
    env = {**os.environ, **{f"GIT_{role}_{field}": value for role in ("AUTHOR", "COMMITTER")
                             for field, value in identity.items()}}
    return git("-c", "commit.gpgsign=false", "commit-tree", tree, "-p", upstream,
               cwd=destination, env=env, data=b"chore(release): apply Axurion branding\n").decode().strip()


def pinned_patch(control):
    return git("show", f"{control}:{PATCH}")


def source():
    _, control = context()
    tag, upstream = source_inputs()
    require(not SOURCE.exists(), "Expected a fresh build directory")
    commit = build_source(SOURCE, tag, upstream, pinned_patch(control))
    git("-c", "core.hooksPath=/dev/null", "checkout", "--detach", commit, cwd=SOURCE)
    package = json.loads((SOURCE / "package.json").read_bytes())
    require(package["version"] == tag[1:], "Upstream package version does not match release tag")
    match = re.fullmatch(r"bun@((?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2})", package["packageManager"])
    require(match, "Expected an exact, stable Bun version from upstream package.json")
    output(source_sha=commit, version=tag[1:], bun_version=match[1])
    print(f"Build source: {commit} (upstream {tag} + validated branding patch)")


def filenames():
    return {target: f"axurion-opencode-{target}.{'tar.gz' if target.startswith('linux-') else 'zip'}"
            for target in TARGETS}


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def checksum_text(directory):
    return "".join(f"{digest(directory / name)}  {name}\n" for name in sorted(filenames().values()))


def verify_assets(directory):
    expected = {*filenames().values(), "SHA256SUMS"}
    require({p.name for p in directory.iterdir()} == expected, "Unexpected or missing release asset")
    require(all(not p.is_symlink() and p.is_file() and 0 < p.stat().st_size < ASSET_LIMIT for p in directory.iterdir()),
            "Assets must be non-empty regular files within GitHub's size limit")
    require(sum(p.stat().st_size for p in directory.iterdir()) < ARTIFACT_LIMIT,
            "Combined assets exceed the 2 GiB artifact budget; review packaging before publishing")
    checksums = directory / "SHA256SUMS"
    require(checksums.stat().st_size < 4096 and checksums.read_text(encoding="ascii") == checksum_text(directory),
            "Asset checksum mismatch")


def pack():
    context()
    source_inputs()
    dist = SOURCE / "packages/cli/dist"
    built = {p.name.removeprefix("cli-") for p in dist.iterdir() if p.name.startswith("cli-")}
    require(built == set(TARGETS), "Upstream CLI targets changed; review the release matrix")
    ASSETS.mkdir()
    require((SOURCE / "LICENSE").is_file(), "Upstream license is missing")
    for target, name in filenames().items():
        executable = "opencode.exe" if target.startswith("windows-") else "opencode"
        binary = dist / f"cli-{target}" / "bin" / executable
        require(binary.is_file() and not binary.is_symlink() and binary.stat().st_size > 0, f"Missing binary: {target}")
        with tempfile.TemporaryDirectory() as stage:
            shutil.copyfile(binary, Path(stage) / executable)
            shutil.copyfile(SOURCE / "LICENSE", Path(stage) / "LICENSE")
            (Path(stage) / executable).chmod(0o755)
            asset = (ASSETS / name).resolve()
            if name.endswith(".zip"):
                run("zip", "-X", "-q", str(asset), executable, "LICENSE", cwd=stage)
            else:
                run("tar", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner", "-czf", str(asset),
                    "-C", stage, executable, "LICENSE")
    (ASSETS / "SHA256SUMS").write_text(checksum_text(ASSETS), encoding="ascii")
    verify_assets(ASSETS)


def unpack_artifact(archive, directory):
    expected = {*filenames().values(), "SHA256SUMS"}
    with zipfile.ZipFile(archive) as zipped:
        entries = zipped.infolist()
        require(len(entries) == len(expected) and {entry.filename for entry in entries} == expected,
                "Artifact has unexpected, duplicated or missing paths")
        require(sum(entry.file_size for entry in entries) < ARTIFACT_LIMIT, "Artifact expands beyond the 2 GiB budget")
        for entry in entries:
            mode = stat.S_IFMT(entry.external_attr >> 16)
            limit = 4096 if entry.filename == "SHA256SUMS" else ASSET_LIMIT
            require(mode in {0, stat.S_IFREG} and 0 < entry.file_size < limit, "Invalid artifact member type or size")
            with zipped.open(entry) as source, (directory / entry.filename).open("xb") as target:
                shutil.copyfileobj(source, target)
    verify_assets(directory)


def download_artifact(work, destination, control):
    artifact_id = os.environ["ARTIFACT_ID"]
    run_id, attempt = os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"]
    expected_digest = os.environ["ARTIFACT_DIGEST"]
    require(all(re.fullmatch(r"[1-9][0-9]{0,19}", value) for value in (artifact_id, run_id, attempt)),
            "Invalid workflow or artifact ID")
    require(DIGEST.fullmatch(expected_digest), "Invalid artifact digest")
    endpoint = f"repos/{FORK}/actions/artifacts/{artifact_id}"
    meta = api(endpoint)
    require(meta["name"] == f"axurion-release-{run_id}-{attempt}" and str(meta["workflow_run"]["id"]) == run_id
            and meta["workflow_run"]["head_sha"] == control and not meta["expired"]
            and 0 < meta["size_in_bytes"] < ARTIFACT_LIMIT + 1024**2
            and meta["digest"] == f"sha256:{expected_digest}", "Artifact does not match this workflow run and SHA")
    archive = work / "artifact.zip"
    # curl drops Authorization on the redirect to blob storage; never use --location-trusted here.
    run("curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--max-time", "600",
        "--header", "@-", "--output", str(archive), f"https://api.github.com/{endpoint}/zip",
        data=f"Authorization: Bearer {os.environ['GH_TOKEN']}\n".encode())
    require(digest(archive) == expected_digest, "Downloaded artifact archive digest mismatch")
    destination.mkdir()
    unpack_artifact(archive, destination)


def publish():
    event, control = context()
    require(publish_requested(event), "Dry-run cannot publish")
    require(os.environ.get("AXURION_RELEASE_TOKEN"), "Configure the axurion-release environment secret AXURION_RELEASE_TOKEN")
    tag, upstream = source_inputs()
    expected_source = os.environ["SOURCE_SHA"]
    require(SHA.fullmatch(expected_source), "Invalid built source SHA")
    release_tag = f"axurion-{tag}"
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        assets = work / "assets"
        download_artifact(work, assets, control)
        source_repo = work / "source"
        # Materialize only the approved files. Do not run anything from this checkout or from the build artifact.
        require(build_source(source_repo, tag, upstream, pinned_patch(control), full=True) == expected_source,
                "Built source SHA does not match independently reconstructed release source")
        current_branch(control)
        candidates = releases(UPSTREAM)
        require(candidates and tag == candidates[-1] and upstream_sha(tag) == upstream,
                "Newest stable upstream release changed; run again")
        fork = releases(FORK, "axurion-")
        require(not fork or stable_version(tag) > stable_version(fork[-1]), "Candidate is not newer than the fork release")
        require(not any(item["tag_name"] == release_tag for page in api(
            f"repos/{FORK}/releases?per_page=100", "--paginate", "--slurp") for item in page),
            "A matching GitHub release already exists, including drafts; review it before retrying")
        fork_url = f"https://github.com/{FORK}.git"
        ref = f"refs/tags/{release_tag}"
        existing = git("ls-remote", "--refs", fork_url, ref, cwd=source_repo).decode().strip()
        require(not existing or existing == f"{expected_source}\t{ref}", "Release tag points to a different commit; never overwrite it")
        release_env = {**os.environ, "GH_TOKEN": os.environ["AXURION_RELEASE_TOKEN"]}
        if not existing:
            run("git", "-c", "credential.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential",
                "-c", "core.hooksPath=/dev/null", "push", "--porcelain", fork_url, f"{expected_source}:{ref}",
                cwd=source_repo, env=release_env, capture=False)
        require(git("ls-remote", "--refs", fork_url, ref, cwd=source_repo).decode().strip()
                == f"{expected_source}\t{ref}", "Remote tag does not point to the built commit")
        release_notes = (
            f"Axurion build of [{tag}](https://github.com/{UPSTREAM}/releases/tag/{tag}).\n\n"
            f"Upstream commit: `{upstream}` · Patched source: `{expected_source}` · Review: `{control}`.\n\n"
            "Standalone Bun CLI archives for Linux, macOS and Windows; unsigned, with `SHA256SUMS`. "
            "Set `OPENCODE_DISABLE_AUTOUPDATE=1` when running these binaries and follow the fork README "
            "to isolate your state. Update manually; do not use `opencode upgrade` for the fork. "
            "No Desktop installers, package-manager packages or auto-update feed are provided."
        )
        gh_release = ("gh", "release")
        run(*gh_release, "create", release_tag, "--repo", FORK, "--draft", "--verify-tag", "--latest=false",
            "--target", expected_source, "--title", f"Axurion OpenCode {tag}", "--notes", release_notes, env=release_env, capture=False)
        run(*gh_release, "upload", release_tag, *(str(p) for p in sorted(assets.iterdir())),
            "--repo", FORK, env=release_env, capture=False)
        release = json.loads(run(*gh_release, "view", release_tag, "--repo", FORK, "--json", "databaseId,isDraft"))
        release_id = str(release["databaseId"])
        require(release["isDraft"] and re.fullmatch(r"[1-9][0-9]{0,19}", release_id), "Expected a draft release")
        uploaded = api(f"repos/{FORK}/releases/{release_id}/assets?per_page=100")
        require(len(uploaded) == len(list(assets.iterdir())) and
                {item["name"]: (item["state"], item["digest"]) for item in uploaded} ==
                {p.name: ("uploaded", f"sha256:{digest(p)}") for p in assets.iterdir()},
                "Draft release assets do not match the verified files")
        current_branch(control)
        require(api(f"repos/{FORK}/git/ref/tags/{release_tag}")["object"]["sha"] == expected_source,
                "Release tag moved before publishing")
        run(*gh_release, "edit", release_tag, "--repo", FORK, "--draft=false", "--latest", env=release_env, capture=False)


if __name__ == "__main__":
    commands = {"plan": plan, "source": source, "pack": pack, "publish": publish}
    try:
        require(len(sys.argv) == 2 and sys.argv[1] in commands, "Usage: release.py plan|source|pack|publish")
        commands[sys.argv[1]]()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as error:
        sys.exit(f"Axurion release stopped: {error}")
