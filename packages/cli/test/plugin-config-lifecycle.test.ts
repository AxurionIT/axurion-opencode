import { expect, test } from "bun:test"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { parse } from "jsonc-parser"
import { writePluginConfig } from "../src/commands/handlers/plugin/add"
import { removePluginConfig } from "../src/commands/handlers/plugin/remove"
import { tmpdir } from "./fixture/tmpdir"
import { isolatedEnv } from "./fixture/environment"

test("adds and removes a plugin in JSONC without losing unrelated keys or comments", async () => {
  await using root = await tmpdir()
  const file = path.join(root.path, "opencode.jsonc")
  const spec = "@fixture/context7-plugin@latest"
  await writeFile(file, `{
  // Keep the user's provider configuration
  "provider": { "fixture": { "options": { "apiKey": "secret" } } },
  "plugins": [{ "package": "@fixture/existing", "options": { "enabled": true } }],
  "mcp": { "context7": { "type": "remote", "url": "https://example.invalid/mcp" } },
}\n`)

  expect(await writePluginConfig(file, spec)).toBe(true)
  const added = await readFile(file, "utf8")
  expect(added).toContain("// Keep the user's provider configuration")
  expect(parse(added)).toEqual({
    provider: { fixture: { options: { apiKey: "secret" } } },
    plugins: [{ package: "@fixture/existing", options: { enabled: true } }, spec],
    mcp: { context7: { type: "remote", url: "https://example.invalid/mcp" } },
  })
  expect(await writePluginConfig(file, spec)).toBe(false)
  expect(await readFile(file, "utf8")).toBe(added)
  expect(await removePluginConfig(file, spec)).toBe(true)
  const removed = await readFile(file, "utf8")
  expect(removed).toContain("// Keep the user's provider configuration")
  expect(parse(removed)).toEqual({
    provider: { fixture: { options: { apiKey: "secret" } } },
    plugins: [{ package: "@fixture/existing", options: { enabled: true } }],
    mcp: { context7: { type: "remote", url: "https://example.invalid/mcp" } },
  })
  expect(await removePluginConfig(file, spec)).toBe(false)
  expect(await readFile(file, "utf8")).toBe(removed)
})

test("recognizes object package entries and removes only exact matches", async () => {
  await using root = await tmpdir()
  const file = path.join(root.path, "opencode.jsonc")
  await writeFile(file, JSON.stringify({ plugins: ["plugin@latest", { package: "plugin", options: { key: "value" } }, "plugin"] }))
  expect(await writePluginConfig(file, "plugin")).toBe(false)
  expect(await removePluginConfig(file, "plugin")).toBe(true)
  expect(parse(await readFile(file, "utf8"))).toEqual({ plugins: ["plugin@latest"] })
})

test.each(["{ invalid", "[]", '{ "plugins": {} }'])("rejects invalid configuration without changing it: %s", async (text) => {
  await using root = await tmpdir()
  const file = path.join(root.path, "opencode.jsonc")
  await writeFile(file, text)
  await expect(writePluginConfig(file, "plugin")).rejects.toThrow()
  await expect(removePluginConfig(file, "plugin")).rejects.toThrow()
  expect(await readFile(file, "utf8")).toBe(text)
})

test("CLI installs a local registry plugin and removes its configuration", async () => {
  await using root = await tmpdir()
  const packageDir = path.join(root.path, "fixture", "package")
  await mkdir(packageDir, { recursive: true })
  await writeFile(path.join(packageDir, "package.json"), JSON.stringify({ name: "fixture-cli-plugin", version: "1.0.0", exports: "./index.js" }))
  await writeFile(path.join(packageDir, "index.js"), "export default {}\n")
  const tar = Bun.spawn(["tar", "-czf", "package.tgz", "package"], { cwd: path.dirname(packageDir), stdout: "pipe", stderr: "pipe" })
  expect(await new Response(tar.stderr).text()).toBe("")
  expect(await tar.exited).toBe(0)
  const tarball = await Bun.file(path.join(root.path, "fixture", "package.tgz")).bytes()
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/fixture-cli-plugin") return Response.json({
        name: "fixture-cli-plugin",
        "dist-tags": { latest: "1.0.0" },
        versions: { "1.0.0": { name: "fixture-cli-plugin", version: "1.0.0", dist: { tarball: `${url.origin}/package.tgz` } } },
      })
      if (url.pathname === "/package.tgz") return new Response(tarball)
      return new Response("not found", { status: 404 })
    },
  })
  try {
    const env = isolatedEnv(root.path, { npm_config_registry: server.url.toString(), npm_config_audit: "false" })
    const config = path.join(root.path, "config", "opencode.jsonc")
    await mkdir(path.dirname(config), { recursive: true })
    await writeFile(config, '{\n  // preserved\n  "mcp": {}\n}\n')
    const run = async (...args: string[]) => {
      const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), "plugin", ...args], {
        cwd: path.join(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe",
      })
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      expect(stderr).toBe("")
      expect(exitCode).toBe(0)
      return stdout
    }
    expect(await run("add", "fixture-cli-plugin@1.0.0")).toContain("installed and added")
    expect(parse(await readFile(config, "utf8"))).toEqual({ mcp: {}, plugins: ["fixture-cli-plugin@1.0.0"] })
    expect(await run("remove", "fixture-cli-plugin@1.0.0")).toContain("removed from")
    const removed = await readFile(config, "utf8")
    expect(removed).toContain("// preserved")
    expect(parse(removed)).toEqual({ mcp: {}, plugins: [] })
  } finally {
    await server.stop(true)
  }
}, 90_000) // Two CLI cold starts and a real npm installation are slower on Windows CI.

test("creates a missing configuration and does not create one when removing", async () => {
  await using root = await tmpdir()
  const file = path.join(root.path, "nested", "opencode.jsonc")
  expect(await removePluginConfig(file, "plugin")).toBe(false)
  expect(await writePluginConfig(file, "plugin")).toBe(true)
  expect(parse(await readFile(file, "utf8"))).toEqual({ plugins: ["plugin"] })
})
