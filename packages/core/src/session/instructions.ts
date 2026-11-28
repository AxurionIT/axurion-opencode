export * as SessionInstructions from "./instructions.js"

import type { PlatformPath } from "path"
import { Context, Effect, Layer, Option, Ref, Result, Schema } from "effect"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { FSUtil } from "@opencode/util/fs-util"
import { comparablePath, containsDirectory, sameDirectory } from "@opencode/util/path"
import { Bus } from "../bus.js"
import { Database } from "../database/database.js"
import { Environment } from "../environment/index.js"
import { EnvironmentPath } from "../environment/path.js"
import { EnvironmentUnavailable } from "../environment/unavailable.js"
import type { FileAccess } from "../file-access.js"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { Instructions } from "../instructions/index.js"
import { Location } from "../location.js"
import { SessionEvent } from "./event.js"
import { MessageDecodeError } from "./error.js"
import { SessionHistory } from "./history.js"
import { SessionMessage } from "./message.js"
import { SessionSchema } from "./schema.js"

// Guidance belongs in context; a file this large is not guidance, so it is skipped instead of crowding out history.
const MAX_BYTES = 512 * 1024

const InjectedMetadata = Schema.Struct({
  instruction: Schema.Struct({ paths: Schema.Array(Schema.String) }),
})

export interface Interface {
  readonly discover: (input: {
    readonly sessionID: SessionSchema.ID
    readonly target: FileAccess.Target
    readonly workingDirectory: { readonly absolute: string; readonly environment: Environment.Interface }
    readonly isDirectory: boolean
    readonly names: ReadonlyArray<string>
  }) => Effect.Effect<void, MessageDecodeError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionInstructions") {}

/** Walks upward from `start` via `rules`, stopping inclusively at `stop` (when given) or the filesystem root. */
export function ancestors(start: string, stop: string | undefined, rules: PlatformPath): string[] {
  const dirs: string[] = []
  let current = start
  while (true) {
    dirs.push(current)
    if (stop !== undefined && sameDirectory(current, stop)) break
    const parent = rules.dirname(current)
    if (parent === current) break
    current = parent
  }
  return dirs
}

export const readFile = (
  environment: Pick<Environment.Interface, "files" | "spawner">,
  target: string,
  displayPath = target,
): Effect.Effect<InstructionDiscovery.File | Instructions.Unavailable | undefined> =>
  environment.spawner === EnvironmentUnavailable.spawner
    ? Effect.undefined
    : // One bounded read follows symlinks and rejects oversized targets before decoding.
      Effect.result(environment.files.read(target, { offset: 0, length: MAX_BYTES + 1 })).pipe(
        Effect.map((file) => {
          if (Result.isFailure(file))
            return file.failure._tag === "Environment.Failed" && !isAccessDenied(file.failure.cause)
              ? Instructions.unavailable
              : undefined
          if (file.success.info.size > MAX_BYTES || file.success.bytes.byteLength > MAX_BYTES) return undefined
          return new InstructionDiscovery.File({
            path: displayPath,
            content: new TextDecoder().decode(file.success.bytes),
          })
        }),
      )

/** Reads candidate paths in priority order; returns the first found file, `unavailable`, or `undefined`. */
export const readFirst = (
  environment: Pick<Environment.Interface, "files" | "spawner">,
  targets: ReadonlyArray<string>,
  formatPath: (filepath: string) => string = (filepath) => filepath,
): Effect.Effect<InstructionDiscovery.File | Instructions.Unavailable | undefined> =>
  Effect.forEach(targets, (target) => readFile(environment, target, formatPath(target)), {
    concurrency: "unbounded",
  }).pipe(Effect.map((outcomes) => outcomes.find((outcome) => outcome !== undefined)))

/** Walks upward through `environment.files`, picking the highest-priority instruction file per directory. */
export const discoverUp = Effect.fn("SessionInstructions.discoverUp")(function* (options: {
  readonly environment: Pick<Environment.Interface, "files" | "path" | "spawner">
  readonly start: string
  readonly stop?: string
  readonly names: ReadonlyArray<string>
  readonly exclude?: ReadonlySet<string>
  readonly formatPath?: (filepath: string) => string
}) {
  const outcomes = yield* Effect.forEach(
    ancestors(options.start, options.stop, options.environment.path),
    (dir) =>
      readFirst(
        options.environment,
        options.names
          .map((name) => options.environment.path.join(dir, name))
          .filter((target) => !options.exclude?.has(target)),
        options.formatPath,
      ),
    { concurrency: "unbounded" },
  )
  return {
    files: outcomes.filter((item): item is InstructionDiscovery.File => item instanceof InstructionDiscovery.File),
    unavailable: outcomes.some((item) => item === Instructions.unavailable),
  }
})

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const environment = yield* Environment.Service
    const fs = yield* FSUtil.Service
    const db = (yield* Database.Service).db
    const location = yield* Location.Service
    const root = environment.local
      ? yield* fs.resolve(location.project.directory)
      : environment.path.resolve(location.project.directory)
    // In-memory claim guards concurrent same-step reads; released on settle so compaction/revert re-injects.
    const inFlight = yield* Ref.make<Map<SessionSchema.ID, Set<string>>>(new Map())

    const discover = Effect.fn("SessionInstructions.discover")(function* (input: Parameters<Interface["discover"]>[0]) {
      const targetEnv = input.target.environment
      // Skip external reads on this Location's environment; paired-machine reads still walk their ancestors.
      if (targetEnv.id === environment.id && input.target.externalDirectory !== undefined) return
      const rules = targetEnv.path
      const resolve = (value: string) => (targetEnv.local ? fs.resolve(value) : Effect.succeed(rules.resolve(value)))
      const resolved = yield* resolve(input.target.absolute)
      // Stop before the active cwd when it shares the target's environment, or before the Location root when
      // reading a local file while cwd is on a paired machine (initial instructions already cover Location root).
      const stop =
        targetEnv.id === input.workingDirectory.environment.id
          ? yield* resolve(input.workingDirectory.absolute)
          : targetEnv.id === environment.id
            ? yield* resolve(location.directory)
            : undefined
      const start = input.isDirectory ? resolved : rules.dirname(resolved)
      const format = (filepath: string) =>
        targetEnv.id === environment.id ? filepath : EnvironmentPath.format(targetEnv.id, filepath)
      // If the read file itself is the top-priority instruction in its directory, skip that directory so we
      // neither re-inject it nor fall back to CLAUDE.md in the same directory.
      const dirs = ancestors(start, stop, rules)
        .filter(
          (dir) =>
            (stop === undefined || !containsDirectory(dir, stop)) &&
            (input.isDirectory ||
              input.names.length === 0 ||
              !sameDirectory(rules.join(dir, input.names[0]), resolved)),
        )
        .map((dir) => ({ dir, key: normalizeKey(format(dir)) }))
      if (dirs.length === 0) return

      const claimed = yield* Ref.modify(inFlight, (map) => {
        const existing = map.get(input.sessionID) ?? new Set<string>()
        const newlyClaimed = dirs.filter((entry) => !existing.has(entry.key))
        if (newlyClaimed.length === 0) return [newlyClaimed, map]
        const next = new Map(map)
        next.set(input.sessionID, new Set([...existing, ...newlyClaimed.map((entry) => entry.key)]))
        return [newlyClaimed, next]
      })
      if (claimed.length === 0) return

      yield* Effect.gen(function* () {
        const alreadyInjected = yield* previouslyInjected(db, input.sessionID)
        // Skip directories whose instructions are already in durable session history before hitting the wire.
        const pending = claimed.filter(
          ({ dir }) => !input.names.some((name) => alreadyInjected.has(normalizeKey(format(rules.join(dir, name))))),
        )
        if (pending.length === 0) return
        const outcomes = yield* Effect.forEach(
          pending,
          ({ dir }) =>
            readFirst(
              targetEnv,
              input.names
                .map((name) => rules.join(dir, name))
                .filter((target) => input.isDirectory || !sameDirectory(target, resolved)),
              format,
            ),
          { concurrency: "unbounded" },
        )
        const readable = outcomes.filter(
          (item): item is InstructionDiscovery.File => item instanceof InstructionDiscovery.File,
        )
        if (readable.length === 0) return
        // Publish directly rather than through Session.synthetic to avoid a LocationServiceMap layer cycle.
        yield* bus.publish(SessionEvent.Synthetic, {
          sessionID: input.sessionID,
          text: readable.map((file) => `Instructions from: ${file.path}\n${file.content}`).join("\n\n"),
          description: `Loaded ${readable.map((file) => describePath(root, file.path, environment.path)).join(", ")}`,
          metadata: { instruction: { paths: readable.map((file) => file.path) } },
        })
      }).pipe(
        Effect.ensuring(
          Ref.update(inFlight, (map) => {
            const existing = map.get(input.sessionID)
            if (!existing) return map
            const keys = new Set(claimed.map((entry) => entry.key))
            const remaining = new Set([...existing].filter((key) => !keys.has(key)))
            const next = new Map(map)
            if (remaining.size === 0) next.delete(input.sessionID)
            else next.set(input.sessionID, remaining)
            return next
          }),
        ),
      )
    })

    return Service.of({ discover })
  }),
)

function isAccessDenied(cause: unknown) {
  return (
    cause !== null &&
    typeof cause === "object" &&
    "code" in cause &&
    (cause.code === "EPERM" || cause.code === "EACCES")
  )
}

function normalizeKey(filepath: string) {
  const parsed = EnvironmentPath.parse(filepath)
  const comparable = (value: string) => {
    const key = comparablePath(value)
    return /^[a-z]:\//i.test(key) || key.startsWith("//") ? key.toLowerCase() : key
  }
  return parsed ? `${parsed.environment}:${comparable(parsed.path)}` : comparable(filepath)
}

function previouslyInjected(db: Database.Interface["db"], sessionID: SessionSchema.ID) {
  return Effect.gen(function* () {
    const history = yield* SessionHistory.synthetics(db, sessionID)
    return new Set(
      history
        .filter((message): message is SessionMessage.Synthetic => message.type === "synthetic")
        .flatMap(
          (message) =>
            Option.getOrUndefined(Schema.decodeUnknownOption(InjectedMetadata)(message.metadata))?.instruction.paths ??
            [],
        )
        .map(normalizeKey),
    )
  })
}

function describePath(root: string, filepath: string, rules: PlatformPath) {
  return !EnvironmentPath.parse(filepath) && containsDirectory(root, filepath)
    ? rules.relative(root, filepath)
    : filepath
}

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Bus.node, Database.node, Environment.node, FSUtil.node, Location.node],
})
