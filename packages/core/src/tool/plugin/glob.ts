export * as GlobTool from "./glob.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import { Effect, Schema } from "effect"
import { toolFailure } from "../runtime.js"
import { ToolSearch } from "../search.js"
import { FileSystem } from "../../filesystem.js"
import { Location } from "../../location.js"
import { FileAccess } from "../../file-access.js"
import { Ripgrep } from "../../ripgrep.js"
import { RelativePath } from "../../schema.js"
import { Permission } from "../../permission.js"

export const name = "glob"

export const Input = Schema.Struct({
  pattern: FileSystem.GlobInput.fields.pattern.annotate({ description: "Glob pattern to match files against" }),
  path: Schema.optionalKey(RelativePath).annotate({
    description: "Directory to search. Defaults to the current working directory.",
  }),
  hidden: FileSystem.GlobInput.fields.hidden.annotate({
    description: "Include hidden files and directories (default: false).",
  }),
  limit: FileSystem.GlobInput.fields.limit.annotate({
    description: `Maximum number of matching files to return (default: ${FileSystem.DEFAULT_SEARCH_LIMIT})`,
  }),
})

export const Output = Schema.Array(FileSystem.Entry)
type EncodedOutput = typeof Output.Encoded

/** Format raw search results into the concise line-oriented output models expect. */
export const toModelContent = (entries: EncodedOutput, truncated = false) => {
  const lines = entries.length === 0 ? ["No files found"] : entries.map((item) => item.path)
  if (truncated)
    lines.push(
      "",
      `(Results are truncated: showing first ${entries.length} results. Consider using a more specific path or pattern.)`,
    )
  return lines.join("\n")
}

/** Glob leaf that defaults its filesystem root to the active Location. */
export const Plugin = {
  id: "opencode.tool.glob",
  effect: Effect.fn("GlobTool.Plugin")(function* (ctx: Context) {
    const ripgrep = yield* Ripgrep.Service
    const location = yield* Location.Service
    const access = yield* FileAccess.Service
    const permission = yield* Permission.Service

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: 'Search file paths using a glob pattern (examples: "**/*.ts", "src/**/*.tsx").',
          input: Input,
          output: Output,
          execute: (input, context) =>
            Effect.gen(function* () {
              const searchPath = input.path === "undefined" || input.path === "null" ? undefined : input.path
              const target = yield* access.resolve({ path: searchPath ?? ".", kind: "directory" })
              yield* ToolSearch.available(target.environment)
              yield* access.authorizeExternal([target], context)
              yield* permission.assert({
                action: name,
                resources: [input.pattern],
                save: ["*"],
                metadata: {
                  root: searchPath ?? ".",
                  path: searchPath,
                  hidden: input.hidden,
                  limit: input.limit,
                },
                ...Permission.invocation(context),
              })
              const type = yield* ToolSearch.pathType(target.environment.files, target.absolute, searchPath ?? ".")
              if (type !== "directory")
                return yield* Effect.fail(
                  new ToolFailure({ message: `Search path is not a directory: ${searchPath ?? "."}` }),
                )
              const root = target.absolute
              // The search runs on the machine the path names, so its own path rules join every result.
              const rules = target.environment.path
              const result = yield* ToolSearch.bounded(input.limit ?? FileSystem.DEFAULT_SEARCH_LIMIT, (limit) =>
                ripgrep.glob({
                  environment: target.environment,
                  cwd: root,
                  pattern: input.pattern,
                  hidden: input.hidden,
                  limit,
                }),
              )
              // A file on another machine is named by its absolute path there, with the machine in front, so the model
              // can address it again; this server's own files stay relative to the Location.
              const shown = result.items.map((entry) => {
                const absolute = rules.resolve(root, entry.path)
                if (target.machine !== undefined) {
                  const named = ToolSearch.formatMachinePath(target.machine, rules, absolute)
                  return { entry, path: RelativePath.make(named), display: named }
                }
                return {
                  entry,
                  path: RelativePath.make(rules.relative(location.directory, absolute)),
                  display: absolute,
                }
              })
              return {
                entries: shown.map((item) => FileSystem.Entry.make({ ...item.entry, path: item.path })),
                content: toModelContent(
                  shown.map((item) => ({ ...item.entry, path: item.display })),
                  result.truncated,
                ),
                truncated: result.truncated,
              }
            }).pipe(
              Effect.map((result) => ({
                output: result.entries,
                content: result.content,
                metadata: { count: result.entries.length, truncated: result.truncated },
              })),
              Effect.mapError((error) =>
                error instanceof Ripgrep.Unavailable
                  ? new ToolFailure({ message: error.message })
                  : error instanceof Ripgrep.InvalidGlobError
                    ? new ToolFailure({ message: `Invalid glob in pattern ${error.message}` })
                    : toolFailure(`Unable to find files matching ${input.pattern}`)(error),
              ),
            ),
        }),
      )
      .pipe(Effect.orDie)
  }),
}
