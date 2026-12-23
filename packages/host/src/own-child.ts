import { Effect, FileSystem, Option, Path } from 'effect'
import { OwnEntry } from './own-entry.ts'

/** One child entry of a plugin: the source file beside the module that starts it, and the hidden command a bundle re-enters it with. */
export interface ChildEntry {
  readonly file: string
  readonly hidden: string
}

/** One child, ready to spawn: the executable and the arguments after it. */
export interface ChildCommand {
  readonly execPath: string
  readonly args: ReadonlyArray<string>
}

/**
 * The command that runs `input.entry`, or `undefined` when this build can reach it neither way: the source file when it is
 * there, the bundle re-entered with its hidden command when the running script is a `.mjs` or a compiled binary's `$bunfs`
 * entry. Pure, so both shapes are a test.
 */
const command = (input: {
  /** The source entry `input.entry.file` resolves to beside the module that starts it, when it resolves at all. */
  readonly source: string | undefined
  /** Whether that source file exists: in a bundle it does not. */
  readonly sourceExists: boolean
  readonly execPath: string
  /** `Host.script`: the script this runtime was started with, absent off Node. */
  readonly script: string | undefined
  readonly entry: ChildEntry
}): ChildCommand | undefined => {
  if (input.source !== undefined && input.sourceExists) return { execPath: input.execPath, args: [input.source] }
  const [execPath, ...args] = OwnEntry.reenter({ execPath: input.execPath, script: input.script, args: [input.entry.hidden] }) ?? []

  return execPath === undefined ? undefined : { execPath, args }
}

/**
 * The child's own arguments: a bundle re-enters the entry with its hidden command first, a source file does not carry
 * one, so an entry reads the same arguments either way.
 */
const args = (input: { readonly args: ReadonlyArray<string>; readonly entry: ChildEntry }) =>
  input.args[0] === input.entry.hidden ? input.args.slice(1) : input.args

/** `command` for this process: reads the source file's existence beside the module and this runtime's script. */
const of = Effect.fn('host own child')(function* (input: {
  readonly entry: ChildEntry
  readonly execPath: string
  readonly script: string | undefined
  /** The module whose neighbours the source entry sits beside: the caller's `import.meta.url`. */
  readonly moduleUrl: string | URL
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const source = yield* path.fromFileUrl(new URL(`./${input.entry.file}`, input.moduleUrl)).pipe(Effect.option)
  const sourceExists = Option.isSome(source) ? yield* fs.exists(source.value).pipe(Effect.orElseSucceed(() => false)) : false

  return command({
    source: Option.getOrUndefined(source),
    sourceExists,
    execPath: input.execPath,
    script: yield* OwnEntry.of(input.script),
    entry: input.entry,
  })
})

/**
 * Where a plugin's own child entry runs from. A checkout ships the file beside the module that starts it; a shipped bundle
 * ships chunks and a binary embeds them, so there the running build is re-entered by a hidden command (`notre __backup`).
 */
export class OwnChild {
  static readonly command = command
  static readonly args = args
  static readonly of = of
}
