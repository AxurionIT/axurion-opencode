import { describe, expect } from "bun:test"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { Database } from "@opencode/core/database/database"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Environment } from "@opencode/core/environment/index"
import { Environments } from "@opencode/core/environment/environments"
import { EnvironmentPath } from "@opencode/core/environment/path"
import { FileAccess } from "@opencode/core/file-access"
import { Flag } from "@opencode/core/flag"
import { Location } from "@opencode/core/location"
import { Machine } from "@opencode/core/machine/index"
import { Machines } from "@opencode/core/machine/machines"
import { Permission } from "@opencode/core/permission"
import { Ripgrep } from "@opencode/core/ripgrep"
import { AbsolutePath } from "@opencode/core/schema"
import { Session } from "@opencode/core/session"
import { Tool } from "@opencode/core/tool"
import { GlobTool } from "@opencode/core/tool/plugin/glob"
import { GrepTool } from "@opencode/core/tool/plugin/grep"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Global } from "@opencode/util/global"
import { Effect, Fiber, Layer, Queue, Stream } from "effect"
import { makeWorker, type Run } from "./fixture/machine-worker"
import { tempGlobalLayer } from "./fixture/global"
import { location } from "./fixture/location"
import { withTempDir } from "./fixture/tmpdir"
import { testEffect } from "./lib/effect"
import { permissionLayer } from "./lib/permission"
import { executeTool, registerToolPlugin, toolIdentity } from "./lib/tool"

const sessionID = Session.ID.make("ses_machine_search_test")

const searchToolsNode = makeLocationNode({
  name: "test/machine-search-plugins",
  layer: Layer.effectDiscard(Effect.all([registerToolPlugin(GlobTool.Plugin), registerToolPlugin(GrepTool.Plugin)])),
  deps: [
    Bus.node,
    Config.node,
    Environment.node,
    FileAccess.node,
    Flag.node,
    Location.node,
    Permission.node,
    Ripgrep.node,
    Tool.node,
  ],
})

const graph = (directory: string, assertions: Permission.AssertInput[] = []) =>
  AppNodeBuilder.build(
    LayerNode.group([
      Bus.node,
      Config.node,
      Database.node,
      Environment.node,
      Environments.node,
      FileAccess.node,
      Flag.node,
      Location.node,
      Machines.node,
      Permission.node,
      Tool.node,
      searchToolsNode,
    ]),
    [
      Config.node.replace(Config.testLayer()),
      Location.node.replace(
        Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(directory) }))),
      ),
      Permission.node.replace(
        permissionLayer({
          assert: (input) => Effect.sync(() => void assertions.push(input)),
        }),
      ),
      Global.node.replace(tempGlobalLayer),
    ],
  )

const call = (name: "glob" | "grep", input: unknown) => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id: `call-${name}`, name, input },
})

/** Waits for the search to reach a process, letting its fiber run. */
const awaitRun = (worker: { readonly runs: ReadonlyArray<Run> }, index: number) =>
  Effect.gen(function* () {
    for (let turn = 0; turn < 1_000; turn++) {
      if (worker.runs.length > index) return worker.runs[index]!
      yield* Effect.yieldNow
    }
    return yield* Effect.die(new Error(`the search never reached process ${index}`))
  })

/** Answers the version probe a connection makes before it searches, as a machine with ripgrep would. */
const answerVersion = (worker: { readonly runs: ReadonlyArray<Run> }, cwd: string) =>
  Effect.gen(function* () {
    const version = yield* awaitRun(worker, 0)
    expect(version.argv).toEqual(["rg", "--version"])
    expect(version.cwd).toBe(cwd)
    yield* version.print("ripgrep 14.1.2\n")
    yield* version.exit(0)
  })

const match = (path: string) =>
  JSON.stringify({
    type: "match",
    data: {
      path: { text: path },
      lines: { text: "needle here\n" },
      line_number: 3,
      absolute_offset: 21,
      submatches: [{ match: { text: "needle" }, start: 0, end: 6 }],
    },
  }) + "\n"

const on = testEffect(Layer.succeed(Flag.Overrides, "machines"))

describe("machine search", () => {
  on.effect("greps and globs on a paired machine, running ripgrep there once per connection", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const machines = yield* Machines.Service
        const id = yield* machines.add("gpu")
        const worker = yield* makeWorker({ connect: (connection) => machines.connect(id, connection) })
        yield* worker.restore
        const machine = yield* machines.get(id)
        yield* machine.files.mkdir("/work")
        const registry = yield* Tool.Service

        const grepping = yield* Effect.forkChild(
          executeTool(registry, call("grep", { pattern: "needle", path: "gpu:/work" })),
          { startImmediately: true },
        )
        yield* answerVersion(worker, "/home/worker")

        const grep = yield* awaitRun(worker, 1)
        expect([grep.argv, grep.cwd]).toEqual([
          ["rg", "--no-config", "--json", "--hidden", "--no-messages", "--glob=!**/.git/**", "--", "needle", "."],
          "/work",
        ])
        yield* grep.print(match("src/a.ts"))
        yield* grep.exit(0)
        expect(yield* Fiber.join(grepping)).toMatchObject({
          status: "completed",
          output: [
            {
              entry: { path: "gpu:/work/src/a.ts", type: "file" },
              line: 3,
              offset: 21,
              text: "needle here\n",
              submatches: [{ text: "needle", start: 0, end: 6 }],
            },
          ],
          content: [{ type: "text", text: "Found 1 matches\ngpu:/work/src/a.ts:\n  Line 3: needle here\n" }],
          metadata: { matches: 1, truncated: false },
        })

        const globbing = yield* Effect.forkChild(
          executeTool(registry, call("glob", { pattern: "*.ts", path: "gpu:/work" })),
          { startImmediately: true },
        )
        // The connection already located ripgrep, so this search starts the real one, not another probe.
        const glob = yield* awaitRun(worker, 2)
        expect([glob.argv, glob.cwd]).toEqual([
          ["rg", "--no-config", "--files", "--glob=*.ts", "--glob=!**/.*", "--glob=!**/.git/**", "."],
          "/work",
        ])
        yield* glob.print("src/a.ts\nsrc/b.ts\n")
        yield* glob.exit(0)
        expect(yield* Fiber.join(globbing)).toMatchObject({
          status: "completed",
          output: [
            { path: "gpu:/work/src/a.ts", type: "file" },
            { path: "gpu:/work/src/b.ts", type: "file" },
          ],
          content: [{ type: "text", text: "gpu:/work/src/a.ts\ngpu:/work/src/b.ts" }],
          metadata: { count: 2, truncated: false },
        })
        expect(worker.runs.filter((run) => run.argv[1] === "--version")).toHaveLength(1)
      }).pipe(Effect.provide(graph(tmp.path))),
    ),
  )

  on.effect("searches a Windows machine's paths by its own rules from a POSIX host", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const machines = yield* Machines.Service
        const id = yield* machines.add("win")
        const worker = yield* makeWorker({ connect: (connection) => machines.connect(id, connection) }, undefined, {
          os: "win32",
          home: "C:\\Users\\worker",
          shell: "pwsh",
        })
        yield* worker.restore
        const machine = yield* machines.get(id)
        yield* machine.files.mkdir("C:\\repo")
        // The memory driver keeps this whole Windows path as one node, which is all a file search checks here.
        yield* machine.files.write("C:\\repo\\src\\a.ts", new TextEncoder().encode("needle\n"))
        const registry = yield* Tool.Service

        const grepping = yield* Effect.forkChild(
          executeTool(registry, call("grep", { pattern: "needle", path: "win:C:\\repo" })),
          { startImmediately: true },
        )
        yield* answerVersion(worker, "C:\\Users\\worker")
        const grep = yield* awaitRun(worker, 1)
        expect(grep.cwd).toBe("C:\\repo")
        yield* grep.print(match("src\\a.ts"))
        yield* grep.exit(0)
        expect(yield* Fiber.join(grepping)).toMatchObject({
          status: "completed",
          // A path on a machine is addressable again with its name in front and forward-slash separators.
          output: [{ entry: { path: "win:C:/repo/src/a.ts", type: "file" } }],
        })

        const globbing = yield* Effect.forkChild(
          executeTool(registry, call("glob", { pattern: "**/*.ts", path: "win:C:\\repo" })),
          { startImmediately: true },
        )
        const glob = yield* awaitRun(worker, 2)
        expect(glob.cwd).toBe("C:\\repo")
        yield* glob.print("src\\a.ts\n")
        yield* glob.exit(0)
        expect(yield* Fiber.join(globbing)).toMatchObject({
          status: "completed",
          output: [{ path: "win:C:/repo/src/a.ts", type: "file" }],
        })

        // A file search splits its path with the machine's rules too.
        const single = yield* Effect.forkChild(
          executeTool(registry, call("grep", { pattern: "needle", path: "win:C:\\repo\\src\\a.ts" })),
          { startImmediately: true },
        )
        const search = yield* awaitRun(worker, 3)
        expect([search.argv.at(-1), search.cwd]).toEqual(["a.ts", "C:\\repo\\src"])
        yield* search.print(match("a.ts"))
        yield* search.exit(0)
        expect(yield* Fiber.join(single)).toMatchObject({
          status: "completed",
          output: [{ entry: { path: "win:C:/repo/src/a.ts", type: "file" } }],
        })
      }).pipe(Effect.provide(graph(tmp.path))),
    ),
  )

  on.effect("greps a UNC share, naming results with a path it can address again", () =>
    withTempDir((tmp) => {
      const share = String.raw`\\server\share\repo`
      return Effect.gen(function* () {
        const machines = yield* Machines.Service
        const id = yield* machines.add("win")
        const worker = yield* makeWorker({ connect: (connection) => machines.connect(id, connection) }, undefined, {
          os: "win32",
          home: String.raw`C:\Users\worker`,
          shell: "pwsh",
        })
        yield* worker.restore
        const machine = yield* machines.get(id)
        yield* machine.files.mkdir(share)
        const registry = yield* Tool.Service

        const grepping = yield* Effect.forkChild(
          executeTool(registry, call("grep", { pattern: "needle", path: `win:${share}` })),
          { startImmediately: true },
        )
        yield* answerVersion(worker, String.raw`C:\Users\worker`)
        const grep = yield* awaitRun(worker, 1)
        expect(grep.cwd).toBe(share)
        yield* grep.print(match(String.raw`src\a.ts`))
        yield* grep.exit(0)
        const result = yield* Fiber.join(grepping)
        expect(result).toMatchObject({
          status: "completed",
          output: [{ entry: { path: String.raw`win:\\server\share\repo\src\a.ts`, type: "file" } }],
        })

        // A UNC result keeps its backslashes: with forward slashes after `win:` it would no longer parse as a path.
        const named = String.raw`win:\\server\share\repo\src\a.ts`
        const parsed = EnvironmentPath.parse(named)
        if (!parsed) return yield* Effect.die(new Error(`${named} is not a machine path`))
        expect(parsed).toEqual({
          environment: Environment.ID.make("win"),
          path: String.raw`\\server\share\repo\src\a.ts`,
        })
        expect(EnvironmentPath.format(parsed.environment, parsed.path)).toBe(named)
      }).pipe(Effect.provide(graph(tmp.path)))
    }),
  )

  on.effect("asks the machine for ripgrep again after its worker reconnects", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const machines = yield* Machines.Service
        const id = yield* machines.add("gpu")
        const worker = yield* makeWorker({ connect: (connection) => machines.connect(id, connection) })
        yield* worker.restore
        const machine = yield* machines.get(id)
        yield* machine.files.mkdir("/work")
        const registry = yield* Tool.Service

        const grepping = yield* Effect.forkChild(
          executeTool(registry, call("grep", { pattern: "needle", path: "gpu:/work" })),
          { startImmediately: true },
        )
        yield* answerVersion(worker, "/home/worker")
        const grep = yield* awaitRun(worker, 1)
        yield* grep.print(match("a.ts"))
        yield* grep.exit(0)
        expect(yield* Fiber.join(grepping)).toMatchObject({ status: "completed" })

        yield* worker.restore
        const globbing = yield* Effect.forkChild(
          executeTool(registry, call("glob", { pattern: "*", path: "gpu:/work" })),
          { startImmediately: true },
        )
        const version = yield* awaitRun(worker, 2)
        expect(version.argv).toEqual(["rg", "--version"])
        yield* version.print("ripgrep 14.1.2\n")
        yield* version.exit(0)
        const glob = yield* awaitRun(worker, 3)
        yield* glob.print("a.ts\n")
        yield* glob.exit(0)
        expect(yield* Fiber.join(globbing)).toMatchObject({
          status: "completed",
          output: [{ path: "gpu:/work/a.ts", type: "file" }],
        })
      }).pipe(Effect.provide(graph(tmp.path))),
    ),
  )

  on.effect("reports a machine that cannot start ripgrep as unavailable instead of a platform error", () =>
    Effect.gen(function* () {
      // A worker that refuses the probe's start, as one whose PATH has no rg does.
      const machine = Machine.make(Environment.ID.make("gpu"))
      const messages = yield* Queue.unbounded<Exclude<Machine.FromWorker, Machine.Hello>>()
      const requested: string[] = []
      yield* Effect.forkChild(
        machine.connect({
          hello: {
            type: "hello",
            protocol: 3,
            os: "linux",
            arch: "x64",
            home: "/home/worker",
            instance: Machine.Instance.make("a"),
            processes: [],
          },
          send: (message) => {
            if (message.type !== "start") return
            requested.push(message.argv[0]!)
            Queue.offerUnsafe(messages, {
              type: "failed",
              id: message.id,
              request: "start",
              message: "spawn rg ENOENT",
            })
          },
          messages: Stream.fromQueue(messages),
        }),
        { startImmediately: true },
      )
      const search = machine.environment.rg
      if (!search) return yield* Effect.die(new Error("the machine has no ripgrep to resolve"))
      const error = yield* search.pipe(Effect.flip)
      expect(requested).toEqual(["rg"])
      expect(String(error)).toContain("ripgrep (rg) could not be started there")
      expect(String(error)).toContain("spawn rg ENOENT")
    }),
  )

  on.effect("reports a machine without ripgrep clearly, and looks again next time", () =>
    withTempDir((tmp) =>
      Effect.gen(function* () {
        const machines = yield* Machines.Service
        const id = yield* machines.add("gpu")
        const worker = yield* makeWorker({ connect: (connection) => machines.connect(id, connection) })
        yield* worker.restore
        const machine = yield* machines.get(id)
        yield* machine.files.mkdir("/work")
        const registry = yield* Tool.Service

        for (const attempt of [0, 1]) {
          const grepping = yield* Effect.forkChild(
            executeTool(registry, call("grep", { pattern: "needle", path: "gpu:/work" })),
            { startImmediately: true },
          )
          const version = yield* awaitRun(worker, attempt)
          expect(version.argv).toEqual(["rg", "--version"])
          yield* version.print("rg: not found\n")
          yield* version.exit(127)
          expect(yield* Fiber.join(grepping)).toEqual({
            status: "error",
            error: {
              type: "tool.execution",
              message:
                "Search is not available on gpu: ripgrep (rg) is not installed or not on its PATH (rg --version exited with 127)",
            },
          })
        }
      }).pipe(Effect.provide(graph(tmp.path))),
    ),
  )
})
