import { describe, expect } from "bun:test"
import path from "node:path"
import { Cause, Deferred, Effect, Exit, Fiber, Layer, PlatformError, Queue, Sink, Stream } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { ExitCode, makeHandle, ProcessId } from "effect/process/ChildProcessSpawner"
import { TestClock } from "effect/testing"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Environment, makeMemoryDriver } from "@opencode/core/environment/index"
import { EnvironmentPath } from "@opencode/core/environment/path"
import { EnvironmentUnavailable } from "@opencode/core/environment/unavailable"
import { FileAccess } from "@opencode/core/file-access"
import { Flag } from "@opencode/core/flag"
import { Location } from "@opencode/core/location"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { AbsolutePath } from "@opencode/core/schema"
import { Shell } from "@opencode/core/shell"
import { Workspace } from "@opencode/core/workspace"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { hostEnvironmentLayer } from "./fixture/environment"
import { tempGlobalLayer } from "./fixture/global"
import { location, tempLocationLayer } from "./fixture/location"
import { disabledPersistentPtyLayer } from "./fixture/persistent-pty"
import { tmpdirScoped } from "./fixture/tmpdir"
import { it } from "./lib/effect"

const makeRemoteEnv = (
  id: string,
  options: {
    readonly chunks?: Uint8Array[]
    readonly pathRules?: path.PlatformPath
    readonly home?: string
    readonly trapTerm?: boolean
    readonly onSignal?: (signal: string) => void
  } = {},
) => {
  const memory = makeMemoryDriver()
  const writes: Array<{ op: "write" | "append" | "remove"; path: string; bytes: number }> = []
  const baseFiles = Environment.makeFiles(memory)
  const files: Environment.Files = {
    ...baseFiles,
    write: (file, bytes) =>
      Effect.sync(() => void writes.push({ op: "write", path: file, bytes: bytes.length })).pipe(
        Effect.andThen(baseFiles.write(file, bytes)),
      ),
    append: (file, bytes) =>
      Effect.sync(() => void writes.push({ op: "append", path: file, bytes: bytes.length })).pipe(
        Effect.andThen(baseFiles.append(file, bytes)),
      ),
    remove: (file) =>
      Effect.sync(() => void writes.push({ op: "remove", path: file, bytes: 0 })).pipe(
        Effect.andThen(baseFiles.remove(file)),
      ),
  }

  const spawner = ChildProcessSpawner.make(() =>
    Effect.gen(function* () {
      const exited = yield* Deferred.make<ExitCode, CrossSpawnSpawner.KilledBySignal>()
      const stream =
        options.trapTerm === true
          ? Stream.never.pipe(Stream.interruptWhen(Deferred.await(exited).pipe(Effect.ignore)))
          : Stream.fromIterable(options.chunks ?? [Buffer.from("ok\n")])
      if (options.trapTerm !== true) yield* Deferred.succeed(exited, ExitCode(0))
      return makeHandle({
        pid: ProcessId(42),
        exitCode: Deferred.await(exited).pipe(
          Effect.mapError((signal) =>
            PlatformError.systemError({ _tag: "Unknown", module: "Test", method: "exitCode", cause: signal }),
          ),
        ),
        isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
        kill: (killOptions) =>
          Effect.gen(function* () {
            const sig = killOptions?.killSignal ?? "SIGTERM"
            options.onSignal?.(sig)
            if (!options.trapTerm || sig === "SIGKILL") {
              yield* Deferred.fail(exited, new CrossSpawnSpawner.KilledBySignal(sig as NodeJS.Signals))
            }
          }),
        stdin: Sink.drain,
        stdout: stream,
        stderr: Stream.empty,
        all: stream,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      })
    }),
  )

  const env: Environment.Interface = {
    id: Environment.ID.make(id),
    local: false,
    path: options.pathRules ?? path.posix,
    shell: "sh",
    ...(options.home !== undefined ? { home: Effect.succeed(options.home) } : {}),
    files,
    spawner,
  }
  return { env, writes }
}

const shellLayer = (extra: LayerNode.Replacements = []) =>
  AppNodeBuilder.build(LayerNode.group([Shell.node, Environment.node]), [
    Location.node.replace(tempLocationLayer),
    Global.node.replace(tempGlobalLayer),
    Config.node.replace(Config.testLayer()),
    PersistentPty.node.replace(disabledPersistentPtyLayer),
    ...extra,
  ])

describe("Shell unified lifecycle and remote output capture", () => {
  it.effect("escalates timeout SIGTERM to SIGKILL on spawned processes via unified lifecycle", () =>
    Effect.gen(function* () {
      const signals: string[] = []
      const firstSignal = yield* Deferred.make<string>()
      const { env } = makeRemoteEnv("pro", {
        trapTerm: true,
        onSignal: (sig) => {
          signals.push(sig)
          Deferred.doneUnsafe(firstSignal, Exit.succeed(sig))
        },
      })

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const info = yield* shell.create({
          command: "trap '' TERM; sleep 60",
          cwd: "/repo",
          timeout: 100,
          environment: env,
        })
        expect(info.status).toBe("running")

        yield* TestClock.adjust("100 millis")
        expect(yield* Deferred.await(firstSignal)).toBe("SIGTERM")
        expect(signals).toEqual(["SIGTERM"])
        expect((yield* shell.get(info.id)).status).toBe("running")

        // Advance past the 3-second STOP_GRACE escalation window.
        yield* TestClock.adjust("3 seconds")
        const done = yield* shell.wait(info.id)
        expect(signals).toEqual(["SIGTERM", "SIGKILL"])
        expect(done.status).toBe("timeout")
        expect(done.signal).toBe("SIGKILL")

        // Calling stop after exit is a no-op and sends no extra signals.
        yield* shell.stop(info.id, "killed")
        expect(signals).toEqual(["SIGTERM", "SIGKILL"])
      }).pipe(Effect.provide(shellLayer()))
    }),
  )

  it.live(
    "streams large remote output in bounded chunks to target.files, formats outputPath, and cleans up on remove",
    () =>
      Effect.gen(function* () {
        // 40 chunks x 16 KiB = 640 KiB (well above the 128 KiB spill & tail threshold).
        const line = "a".repeat(1023) + "\n"
        const chunk = Buffer.from(line.repeat(16))
        const chunks = Array.from({ length: 40 }, () => chunk)
        const totalBytes = chunk.length * chunks.length
        const { env, writes } = makeRemoteEnv("pro", { chunks })

        yield* Effect.gen(function* () {
          const shell = yield* Shell.Service
          const info = yield* shell.create({
            command: "big-build",
            cwd: "/repo",
            timeout: 0,
            environment: env,
          })

          // Off-Location remote output path is prefixed with the target environment ID.
          expect(info.file).toBe(EnvironmentPath.format(env.id, `/tmp/opencode-shell/${info.id}.out`))
          const parsed = EnvironmentPath.parse(info.file)
          expect(parsed).toEqual({ environment: env.id, path: `/tmp/opencode-shell/${info.id}.out` })

          const res = yield* shell.result(info)
          expect(res.info.status).toBe("exited")
          expect(res.info.exit).toBe(0)
          expect(res.capture?.truncated).toBe(true)
          expect(res.capture?.output).toContain(`of 640; full output saved to ${info.file}]`)

          // Streaming used chunked write + append (bounded chunks, never buffering the whole 640 KiB before writing).
          const writeOps = writes.filter((w) => w.op === "write")
          const appendOps = writes.filter((w) => w.op === "append")
          expect(writeOps).toHaveLength(1)
          expect(appendOps.length).toBeGreaterThanOrEqual(3)
          expect(writes.reduce((sum, w) => sum + w.bytes, 0)).toBe(totalBytes)

          // The full output file is readable directly on the target Environment.
          const full = yield* env.files.read(parsed!.path)
          expect(full.info.size).toBe(totalBytes)
          expect(full.bytes.length).toBe(totalBytes)

          // Shell.output can read bytes from cursor 0 (before the in-memory 128 KiB tail) via target.files.
          const head = yield* shell.output(info.id, { cursor: 0, limit: 16 })
          expect(head).toEqual({ output: "a".repeat(16), cursor: 16, size: totalBytes, truncated: false })

          // Removing the command cleans up the spilled file on the target Environment.
          yield* shell.remove(info.id)
          expect(writes.some((w) => w.op === "remove" && w.path === parsed!.path)).toBe(true)
          expect(yield* Environment.exists(env.files, parsed!.path)).toBe(false)
        }).pipe(Effect.provide(shellLayer()))
      }),
  )

  it.live(
    "skips remote writes for small non-truncated output, spills lazily when truncated, and materializes background files",
    () =>
      Effect.gen(function* () {
        const small = makeRemoteEnv("pro", { chunks: [Buffer.from("hello\n")] })
        const bg = makeRemoteEnv("pro", { chunks: [Buffer.from("bg-line\n")] })
        const manyLines = makeRemoteEnv("pro", {
          chunks: [Buffer.from(Array.from({ length: 2100 }, (_, i) => `L${i + 1}\n`).join(""))],
        })

        yield* Effect.gen(function* () {
          const shell = yield* Shell.Service

          // Small non-truncated foreground command: zero remote writes, served straight from memory.
          const smallInfo = yield* shell.create({ command: "echo hello", cwd: "/repo", environment: small.env })
          const smallRes = yield* shell.result(smallInfo)
          expect(smallRes.capture).toEqual({ output: "hello\n", truncated: false })
          expect(small.writes).toEqual([])

          // Background remote command: file is materialized immediately and final bytes flushed on exit.
          const bgInfo = yield* shell.create({
            command: "echo bg-line",
            cwd: "/repo",
            background: true,
            environment: bg.env,
          })
          yield* shell.wait(bgInfo.id)
          const bgParsed = EnvironmentPath.parse(bgInfo.file)!
          const bgRead = yield* bg.env.files.read(bgParsed.path)
          expect(Buffer.from(bgRead.bytes).toString("utf8")).toBe("bg-line\n")

          // Small byte count (< 128 KiB) but > 2000 lines (truncated): lazily spills on result().
          const truncInfo = yield* shell.create({ command: "seq 2100", cwd: "/repo", environment: manyLines.env })
          const truncRes = yield* shell.result(truncInfo)
          expect(truncRes.capture?.truncated).toBe(true)
          const truncParsed = EnvironmentPath.parse(truncInfo.file)!
          const truncRead = yield* manyLines.env.files.read(truncParsed.path)
          expect(Buffer.from(truncRead.bytes).toString("utf8")).toContain("L2100\n")
        }).pipe(Effect.provide(shellLayer()))
      }),
  )

  it.effect("flushes small background remote output to outputPath after the debounce delay while still running", () =>
    Effect.gen(function* () {
      const memory = makeMemoryDriver()
      const files = Environment.makeFiles(memory)
      const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>()
      const exited = yield* Deferred.make<ExitCode>()
      const env: Environment.Interface = {
        id: Environment.ID.make("pro"),
        local: false,
        path: path.posix,
        shell: "sh",
        home: Effect.succeed("/home/alice"),
        files,
        spawner: ChildProcessSpawner.make(() =>
          Effect.succeed(
            makeHandle({
              pid: ProcessId(7),
              exitCode: Deferred.await(exited),
              isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
              kill: () => Deferred.succeed(exited, ExitCode(0)).pipe(Effect.andThen(Queue.end(chunks)), Effect.asVoid),
              stdin: Sink.drain,
              stdout: Stream.fromQueue(chunks),
              stderr: Stream.empty,
              all: Stream.fromQueue(chunks),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              unref: Effect.succeed(Effect.void),
            }),
          ),
        ),
      }

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const info = yield* shell.create({
          command: "tail -f log",
          cwd: "/repo",
          background: true,
          environment: env,
        })
        // POSIX remote machine with home stores output under user's private home cache, not shared /tmp.
        expect(info.file).toBe(EnvironmentPath.format(env.id, `/home/alice/.cache/opencode/shell/${info.id}.out`))
        const parsed = EnvironmentPath.parse(info.file)!

        // Emit 10 bytes (< 128 KiB) while the command keeps running.
        yield* Queue.offer(chunks, Buffer.from("0123456789"))
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow
        // Before the 1s flush delay expires, bytes are still buffered in memory.
        expect(Buffer.from((yield* files.read(parsed.path)).bytes).toString("utf8")).toBe("")

        // Advance TestClock past the 1s flush delay: remote file now holds the 10 bytes while still running.
        yield* TestClock.adjust("1 second")
        for (let i = 0; i < 20; i++) yield* Effect.yieldNow
        expect((yield* shell.get(info.id)).status).toBe("running")
        expect(Buffer.from((yield* files.read(parsed.path)).bytes).toString("utf8")).toBe("0123456789")

        // Clean shutdown: finish stream and exit.
        yield* Queue.end(chunks)
        yield* Deferred.succeed(exited, ExitCode(0))
        yield* shell.wait(info.id)
      }).pipe(Effect.provide(shellLayer()))
    }),
  )

  it.effect(
    "materializes remote outputPath when timeout(id, 0) promotes while output is still draining after exit",
    () =>
      Effect.gen(function* () {
        const memory = makeMemoryDriver()
        const files = Environment.makeFiles(memory)
        const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>()
        const env: Environment.Interface = {
          id: Environment.ID.make("pro"),
          local: false,
          path: path.posix,
          shell: "sh",
          files,
          spawner: ChildProcessSpawner.make(() =>
            Effect.succeed(
              makeHandle({
                pid: ProcessId(8),
                // Process already exited, while stdout stream stays open draining.
                exitCode: Effect.succeed(ExitCode(0)),
                isRunning: Effect.succeed(false),
                kill: () => Queue.end(chunks).pipe(Effect.asVoid),
                stdin: Sink.drain,
                stdout: Stream.fromQueue(chunks),
                stderr: Stream.empty,
                all: Stream.fromQueue(chunks),
                getInputFd: () => Sink.drain,
                getOutputFd: () => Stream.empty,
                unref: Effect.succeed(Effect.void),
              }),
            ),
          ),
        }

        yield* Effect.gen(function* () {
          const shell = yield* Shell.Service
          const info = yield* shell.create({ command: "fast", cwd: "/repo", environment: env })
          yield* Queue.offer(chunks, Buffer.from("draining\n"))
          for (let i = 0; i < 20; i++) yield* Effect.yieldNow

          // Promote to background after exitCode resolved but before stream closed.
          yield* shell.timeout(info.id, 0)
          const parsed = EnvironmentPath.parse(info.file)!
          expect(Buffer.from((yield* files.read(parsed.path)).bytes).toString("utf8")).toBe("draining\n")

          yield* Queue.end(chunks)
          yield* shell.wait(info.id)
        }).pipe(Effect.provide(shellLayer()))
      }),
  )

  it.live("waits for an in-flight first spill during remove and never leaves an orphan remote file", () =>
    Effect.gen(function* () {
      const memory = makeMemoryDriver()
      const baseFiles = Environment.makeFiles(memory)
      const writeStarted = yield* Deferred.make<void>()
      const releaseWrite = yield* Deferred.make<void>()
      const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>()
      const exited = yield* Deferred.make<ExitCode>()
      let writeCalls = 0
      const files: Environment.Files = {
        ...baseFiles,
        write: (file, bytes) =>
          Effect.gen(function* () {
            writeCalls++
            yield* Deferred.succeed(writeStarted, undefined)
            yield* Deferred.await(releaseWrite)
            yield* baseFiles.write(file, bytes)
          }),
      }
      const env: Environment.Interface = {
        id: Environment.ID.make("pro"),
        local: false,
        path: path.posix,
        shell: "sh",
        files,
        spawner: ChildProcessSpawner.make(() =>
          Effect.succeed(
            makeHandle({
              pid: ProcessId(9),
              exitCode: Deferred.await(exited),
              isRunning: Deferred.isDone(exited).pipe(Effect.map((done) => !done)),
              kill: () => Deferred.succeed(exited, ExitCode(0)).pipe(Effect.andThen(Queue.end(chunks)), Effect.asVoid),
              stdin: Sink.drain,
              stdout: Stream.fromQueue(chunks),
              stderr: Stream.empty,
              all: Stream.fromQueue(chunks),
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
              unref: Effect.succeed(Effect.void),
            }),
          ),
        ),
      }

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const info = yield* shell.create({ command: "stream", cwd: "/repo", environment: env })
        const parsed = EnvironmentPath.parse(info.file)!

        // Trigger the first spill (>= 128 KiB), which pauses inside files.write.
        yield* Queue.offer(chunks, Buffer.alloc(128 * 1024, 65))
        yield* Deferred.await(writeStarted)
        expect(writeCalls).toBe(1)

        // Start remove concurrently while the first spill is in flight, then release the write.
        const removing = yield* Effect.forkChild(shell.remove(info.id), { startImmediately: true })
        yield* Deferred.succeed(releaseWrite, undefined)
        yield* Fiber.join(removing)

        // File must not remain on the remote machine, and no second write should have run.
        expect(writeCalls).toBe(1)
        expect(yield* Environment.exists(baseFiles, parsed.path)).toBe(false)
      }).pipe(Effect.provide(shellLayer()))
    }),
  )

  it.live("formats Windows remote output paths using Windows path rules and home directory", () =>
    Effect.gen(function* () {
      const { env } = makeRemoteEnv("win", {
        pathRules: path.win32,
        home: "C:\\Users\\dev",
        chunks: [Buffer.from("ok\n")],
      })

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const info = yield* shell.create({ command: "echo ok", cwd: "C:\\repo", environment: env })
        const expected = `C:\\Users\\dev\\AppData\\Local\\Temp\\opencode-shell\\${info.id}.out`
        expect(info.file).toBe(EnvironmentPath.format(env.id, expected))
        expect(EnvironmentPath.parse(info.file)).toEqual({ environment: env.id, path: expected })
      }).pipe(Effect.provide(shellLayer()))
    }),
  )

  it.live("keeps workspace-location output paths unprefixed and readable via FileAccess", () =>
    Effect.gen(function* () {
      const tmp = yield* tmpdirScoped()
      const workspaceID = Workspace.ID.make("wrk_shell_remote_test")
      const { env } = makeRemoteEnv(workspaceID, {
        chunks: [Buffer.from(Array.from({ length: 2050 }, (_, i) => `line ${i + 1}\n`).join(""))],
      })

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const access = yield* FileAccess.Service
        const info = yield* shell.create({ command: "seq 2050", cwd: "/workspace" })
        // Same environment as the sandboxed Location: plain POSIX path (no wrk_...: prefix).
        expect(info.file).toBe(`/tmp/opencode-shell/${info.id}.out`)
        const res = yield* shell.result(info)
        expect(res.capture?.truncated).toBe(true)

        const resolved = yield* access.resolve({ path: info.file, kind: "file" })
        expect(resolved.environment.id).toBe(env.id)
        const file = yield* resolved.environment.files.read(resolved.absolute)
        expect(Buffer.from(file.bytes).toString("utf8")).toContain("line 2050\n")
      }).pipe(
        Effect.provide(
          AppNodeBuilder.build(LayerNode.group([Shell.node, FileAccess.node]), [
            Location.node.replace(
              Layer.succeed(
                Location.Service,
                Location.Service.of(
                  location(Location.Ref.make({ directory: AbsolutePath.make(tmp.path), workspaceID })),
                ),
              ),
            ),
            Environment.node.replace(Layer.succeed(Environment.Service, env)),
            Global.node.replace(tempGlobalLayer),
            Config.node.replace(Config.testLayer()),
            PersistentPty.node.replace(disabledPersistentPtyLayer),
          ]).pipe(Layer.provide(Layer.succeed(Flag.Overrides, undefined))),
        ),
      )
    }),
  )

  it.live("prefixes local outputPath with local: when the session cwd is on a remote machine", () =>
    Effect.gen(function* () {
      const { env: remoteEnv } = makeRemoteEnv("pro")

      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const hostEnv = yield* Environment.Service
        const info = yield* Effect.provideService(
          shell.create({
            shell: "/bin/sh",
            command: "printf local-ok",
            environment: hostEnv,
          }),
          Environment.CurrentWorkingDirectory,
          { absolute: AbsolutePath.make("/remote/repo"), environment: remoteEnv },
        )
        expect(info.file.startsWith("local:")).toBe(true)
        const parsed = EnvironmentPath.parse(info.file)
        expect(parsed?.environment).toBe(Environment.localID)
        const res = yield* shell.result(info)
        expect(res.capture?.output).toBe("local-ok")
        // Underlying local file exists at the raw (unprefixed) path and is cleaned up on remove.
        expect(yield* Environment.exists(hostEnv.files, parsed!.path)).toBe(true)
        yield* shell.remove(info.id)
        expect(yield* Environment.exists(hostEnv.files, parsed!.path)).toBe(false)
      }).pipe(Effect.provide(shellLayer([Environment.node.replace(hostEnvironmentLayer)])))
    }),
  )

  it.live("evicts remote exited commands past the retention cap and removes their spilled files", () =>
    Effect.gen(function* () {
      const { env } = makeRemoteEnv("pro", {
        chunks: [Buffer.from(Array.from({ length: 2050 }, (_, i) => `r${i}\n`).join(""))],
      })
      yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const first = yield* shell.create({ command: "run 0", cwd: "/repo", environment: env })
        yield* shell.result(first)
        const firstPath = EnvironmentPath.parse(first.file)!.path
        expect(yield* Environment.exists(env.files, firstPath)).toBe(true)

        for (let i = 1; i <= 25; i++) {
          const info = yield* shell.create({ command: `run ${i}`, cwd: "/repo", environment: env })
          yield* shell.wait(info.id)
        }
        // 26th exited command evicts the oldest and deletes its spilled remote file.
        expect(yield* shell.get(first.id).pipe(Effect.flip)).toBeInstanceOf(Shell.NotFoundError)
        expect(yield* Environment.exists(env.files, firstPath)).toBe(false)
      }).pipe(Effect.provide(shellLayer()))
    }),
  )

  it.live("cleans up remote spilled files on Location teardown without failing when remote delete errors", () =>
    Effect.gen(function* () {
      const clean = makeRemoteEnv("pro", {
        chunks: [Buffer.from(Array.from({ length: 2050 }, (_, i) => `line ${i}\n`).join(""))],
      })
      const failing = makeRemoteEnv("broken", {
        chunks: [Buffer.from(Array.from({ length: 2050 }, (_, i) => `err ${i}\n`).join(""))],
      })
      let failedRemoves = 0
      const failingEnv: Environment.Interface = {
        ...failing.env,
        files: {
          ...failing.env.files,
          remove: (file) =>
            Effect.sync(() => {
              failedRemoves++
            }).pipe(Effect.andThen(Effect.fail(new Environment.Failed({ path: file, cause: new Error("offline") })))),
        },
      }

      const files = yield* Effect.gen(function* () {
        const shell = yield* Shell.Service
        const first = yield* shell.create({ command: "seq 2050", cwd: "/repo", environment: clean.env })
        const second = yield* shell.create({ command: "seq 2050", cwd: "/repo", environment: failingEnv })
        yield* shell.result(first)
        yield* shell.result(second)
        const firstPath = EnvironmentPath.parse(first.file)!.path
        const secondPath = EnvironmentPath.parse(second.file)!.path
        expect(yield* Environment.exists(clean.env.files, firstPath)).toBe(true)
        expect(yield* Environment.exists(failing.env.files, secondPath)).toBe(true)
        return { firstPath, secondPath }
      }).pipe(Effect.provide(shellLayer()))

      // Closing the Location scope removed the remote spilled file and tolerated the failing delete.
      expect(yield* Environment.exists(clean.env.files, files.firstPath)).toBe(false)
      expect(failedRemoves).toBe(1)
    }),
  )

  it.effect("skips the periodic shell-output-cleanup timer when no local execution plane exists (workerd)", () =>
    Effect.gen(function* () {
      let reads = 0
      const spyFs = Layer.effect(
        FSUtil.Service,
        Effect.map(FSUtil.Service, (base) =>
          FSUtil.Service.of({
            ...base,
            readDirectoryEntries: (dir) =>
              Effect.sync(() => {
                reads++
              }).pipe(Effect.andThen(base.readDirectoryEntries(dir))),
          }),
        ),
      )
      const layer = AppNodeBuilder.build(Shell.node, [
        CrossSpawnSpawner.node.replace(EnvironmentUnavailable.layer),
        Location.node.replace(tempLocationLayer),
        Global.node.replace(tempGlobalLayer),
        Config.node.replace(Config.testLayer()),
        PersistentPty.node.replace(disabledPersistentPtyLayer),
        FSUtil.node.replace(
          Layer.provide(spyFs, AppNodeBuilder.build(FSUtil.node, [Global.node.replace(tempGlobalLayer)])),
        ),
      ])

      yield* Effect.gen(function* () {
        yield* Shell.Service
        yield* TestClock.adjust("2 hours")
        expect(reads).toBe(0)
      }).pipe(Effect.provide(layer))
    }),
  )
})
