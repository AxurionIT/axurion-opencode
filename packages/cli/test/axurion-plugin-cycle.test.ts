import { expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { initGit, git } from "../../core/test/fixture/git"
import { isolatedEnv } from "./fixture/environment"
import { tmpdir } from "./fixture/tmpdir"

async function invoke(env: ReturnType<typeof isolatedEnv>, ...args: string[]) {
  const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), "plugin", ...args], {
    cwd: path.join(import.meta.dir, ".."),
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, code }
}

async function run(env: ReturnType<typeof isolatedEnv>, ...args: string[]) {
  const result = await invoke(env, ...args)
  expect({ stderr: result.stderr, code: result.code }).toEqual({ stderr: "", code: 0 })
  return result.stdout
}

test("CLI keeps a pinned registry plugin current when a newer version appears", async () => {
  await using root = await tmpdir()
  const packageDir = path.join(root.path, "fixture", "package")
  await mkdir(packageDir, { recursive: true })
  await writeFile(path.join(packageDir, "package.json"), JSON.stringify({ name: "fixture-cycle-plugin", version: "1.0.0", exports: { "./tui": "./tui.js" } }))
  await writeFile(path.join(packageDir, "tui.js"), "export default {}\n")
  const tar = Bun.spawn(["tar", "-czf", "package.tgz", "package"], { cwd: path.dirname(packageDir), stderr: "pipe" })
  expect(await new Response(tar.stderr).text()).toBe("")
  expect(await tar.exited).toBe(0)
  const tarball = await Bun.file(path.join(root.path, "fixture", "package.tgz")).bytes()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/fixture-cycle-plugin") return Response.json({
        name: "fixture-cycle-plugin",
        "dist-tags": { latest: "2.0.0" },
        versions: Object.fromEntries(["1.0.0", "2.0.0"].map((version) => [version, {
          name: "fixture-cycle-plugin", version, dist: { tarball: `${url.origin}/package.tgz` },
        }])),
      })
      if (url.pathname === "/package.tgz") return new Response(tarball)
      return new Response("not found", { status: 404 })
    },
  })
  try {
    const env = isolatedEnv(root.path, { npm_config_registry: server.url.toString(), npm_config_audit: "false" })
    const spec = "fixture-cycle-plugin@1.0.0"
    expect(await run(env, "add", spec)).toContain("installed and added")
    expect(await run(env, "list", "--standalone")).toContain(spec)
    const check = await run(env, "check", spec, "--standalone")
    expect(check).toContain(`${spec} 1.0.0 (current)`)
    expect(await run(env, "update", spec, "--standalone")).toContain("No plugin updates available")
  } finally {
    await server.stop(true)
  }
}, 120_000) // CLI cold starts and a real installation are slower on Windows CI.

test("CLI updates a registry latest plugin when the local registry advances", async () => {
  await using root = await tmpdir()
  const archives = new Map<string, Blob>()
  for (const version of ["1.0.0", "2.0.0"]) {
    const dir = path.join(root.path, version, "package")
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: "fixture-latest-plugin", version, exports: { "./tui": "./tui.js" } }))
    await writeFile(path.join(dir, "tui.js"), "export default {}\n")
    const tar = Bun.spawn(["tar", "-czf", "package.tgz", "package"], { cwd: path.dirname(dir), stderr: "pipe" })
    expect(await new Response(tar.stderr).text()).toBe("")
    expect(await tar.exited).toBe(0)
    archives.set(version, Bun.file(path.join(path.dirname(dir), "package.tgz")))
  }
  const state = { latest: "1.0.0" }
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/fixture-latest-plugin") return Response.json({
        name: "fixture-latest-plugin", "dist-tags": { latest: state.latest },
        versions: Object.fromEntries([...archives.keys()].map((version) => [version, {
          name: "fixture-latest-plugin", version, dist: { tarball: `${url.origin}/${version}.tgz` },
        }])),
      })
      const archive = archives.get(url.pathname.slice(1).replace(/\.tgz$/, ""))
      return archive ? new Response(archive) : new Response("not found", { status: 404 })
    },
  })
  try {
    const env = isolatedEnv(root.path, { npm_config_registry: server.url.toString(), npm_config_audit: "false" })
    const spec = "fixture-latest-plugin@latest"
    expect(await run(env, "add", spec)).toContain("installed and added")
    state.latest = "2.0.0"
    expect(await run(env, "check", spec, "--standalone")).toContain(`${spec} 1.0.0 (update available)`)
    expect(await run(env, "update", spec, "--standalone")).toContain(`Updated TUI plugin "${spec}"`)
    expect(await run(env, "check", spec, "--standalone")).toContain(`${spec} 2.0.0 (current)`)
  } finally {
    await server.stop(true)
  }
}, 240_000) // Real CLI subprocesses and registry installations.

test("CLI checks and updates a local Git branch plugin", async () => {
  await using root = await tmpdir()
  const repository = path.join(root.path, "repository")
  await initGit(repository, "-b", "fixture-branch")
  await writeFile(path.join(repository, "package.json"), JSON.stringify({ name: "fixture-git-cycle", version: "1.0.0", exports: { "./tui": "./tui.js" } }))
  await writeFile(path.join(repository, "tui.js"), "export default {}\n")
  await git(repository, "add", ".")
  await git(repository, "commit", "-m", "initial")
  const first = (await Bun.$`git -C ${repository} rev-parse HEAD`.text()).trim()
  const spec = `git+${pathToFileURL(repository).href}#fixture-branch`
  const env = isolatedEnv(root.path, { npm_config_registry: "http://127.0.0.1:1/", GIT_ALLOW_PROTOCOL: "file" })
  expect(await run(env, "add", spec)).toContain("installed and added")
  const config = path.join(root.path, "config", "cli.json")
  expect(JSON.parse(await readFile(config, "utf8")).plugins).toEqual([spec])
  expect(await run(env, "list", "--standalone")).toContain(first.slice(0, 7))
  await writeFile(path.join(repository, "tui.js"), "export default { changed: true }\n")
  await git(repository, "add", ".")
  await git(repository, "commit", "-m", "update")
  const second = (await Bun.$`git -C ${repository} rev-parse HEAD`.text()).trim()
  expect(await run(env, "check", spec, "--standalone")).toContain(`${spec} ${first.slice(0, 7)} (update available)`)
  expect(await run(env, "update", spec, "--standalone")).toContain(`Updated TUI plugin "${spec}"`)
  expect(await run(env, "check", spec, "--standalone")).toContain(`${spec} ${second.slice(0, 7)} (current)`)
  expect(await run(env, "remove", spec)).toContain("removed from")
  expect(JSON.parse(await readFile(config, "utf8")).plugins).toEqual([])
  const missing = await invoke(env, "check", spec, "--standalone")
  expect(missing.code).toBe(1)
  expect(missing.stderr).toContain(`Plugin is not configured: ${spec}`)
}, 240_000) // Git installations spawn many processes in addition to the CLI cold starts.
