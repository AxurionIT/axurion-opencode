export * as SessionCwdInstructions from "./cwd-instructions.js"

import { makeLocationNode } from "@opencode/util/effect/app-node"
import { containsDirectory } from "@opencode/util/path"
import { eq } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { Database } from "../database/database.js"
import { Environments } from "../environment/environments.js"
import { Environment } from "../environment/index.js"
import { EnvironmentUnavailable } from "../environment/unavailable.js"
import { InstructionDiscovery } from "../instruction-discovery.js"
import { Instructions } from "../instructions/index.js"
import { Location } from "../location.js"
import { SessionCwd } from "./cwd.js"
import { SessionInstructions } from "./instructions.js"
import type { SessionSchema } from "./schema.js"
import { InstructionStateTable } from "./sql.js"

const key = Instructions.Key.make("core/cwd-instructions")

export interface Interface {
  /**
   * Loads the working directory's own instruction file: AGENTS.md, or the CLAUDE.md that stands in
   * for it. Skips when project discovery is off or when local InstructionDiscovery already covers the directory.
   */
  readonly load: (
    cwd: SessionCwd.Resolved | undefined,
    sessionID?: SessionSchema.ID,
  ) => Effect.Effect<Instructions.List>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCwdInstructions") {}

const source = (read: Effect.Effect<InstructionDiscovery.File | Instructions.Unavailable | Instructions.Removed>) =>
  Instructions.make<InstructionDiscovery.File>({
    key,
    codec: Schema.toCodecJson(InstructionDiscovery.File),
    read,
    render: {
      initial: (file) => `Instructions from: ${file.path}\n${file.content}`,
      changed: (_previous, file) => `Instructions from: ${file.path}\n${file.content}`,
      removed: () => "The previous working directory instructions no longer apply.",
    },
  })

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = Option.getOrUndefined(yield* Effect.serviceOption(Database.Service))
    const discovery = yield* InstructionDiscovery.Service
    const environment = yield* Environment.Service
    const environments = yield* Environments.Service
    const location = yield* Location.Service

    const hasStoredInstructions = (sessionID: SessionSchema.ID | undefined) => {
      if (!database || !sessionID) return Effect.succeed(false)
      return database.db
        .select({ values: InstructionStateTable.current_values })
        .from(InstructionStateTable)
        .where(eq(InstructionStateTable.session_id, sessionID))
        .get()
        .pipe(
          Effect.orDie,
          Effect.map((row) => row !== undefined && Object.hasOwn(row.values, key)),
        )
    }

    const coveredByDiscovery = (cwd: SessionCwd.Resolved) =>
      environment.local &&
      cwd.environment.id === environment.id &&
      (cwd.absolute === location.directory ||
        (containsDirectory(location.project.directory, cwd.absolute) &&
          containsDirectory(cwd.absolute, location.directory)))

    const read = (cwd: SessionCwd.Resolved, sessionID: SessionSchema.ID | undefined) =>
      Effect.gen(function* () {
        const names = InstructionDiscovery.filenames(discovery)
        const dirs =
          !environment.local &&
          cwd.environment.id === environment.id &&
          containsDirectory(location.project.directory, cwd.absolute)
            ? SessionInstructions.ancestors(cwd.absolute, location.project.directory, cwd.environment.path)
            : [cwd.absolute]
        const found = yield* SessionInstructions.readFirst(
          cwd.environment,
          dirs.flatMap((dir) => names.map((name) => cwd.environment.path.join(dir, name))),
          (target) => SessionCwd.format(cwd, target, environment.id),
        )
        if (found instanceof InstructionDiscovery.File) return found
        // On a transient error, preserve previously loaded instructions via `unavailable`, but return
        // `removed` when nothing was loaded yet so an offline or removed machine never blocks the first step.
        if (found === Instructions.unavailable)
          return (yield* hasStoredInstructions(sessionID)) ? Instructions.unavailable : Instructions.removed
        return Instructions.removed
      })

    return Service.of({
      load: Effect.fn("SessionCwdInstructions.load")(function* (
        cwd: SessionCwd.Resolved | undefined,
        sessionID?: SessionSchema.ID,
      ) {
        const effective = cwd ?? (environment.local ? undefined : { absolute: location.directory, environment })
        if (
          !effective ||
          !discovery.project ||
          coveredByDiscovery(effective) ||
          effective.environment.spawner === EnvironmentUnavailable.spawner
        )
          return source(Effect.succeed(Instructions.removed))
        // Do not wake a cold or lazy sandbox just to probe for AGENTS.md before the model calls a tool.
        if (!(yield* environments.ready(effective.environment.id)))
          return source(
            hasStoredInstructions(sessionID).pipe(
              Effect.map((stored) => (stored ? Instructions.unavailable : Instructions.removed)),
            ),
          )
        return source(read(effective, sessionID))
      }),
    })
  }),
)

export const node = makeLocationNode({
  service: Service,
  layer,
  deps: [Database.node, Environment.node, Environments.node, InstructionDiscovery.node, Location.node],
})
