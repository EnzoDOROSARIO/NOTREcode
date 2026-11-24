import { checkpointsDiff, checkpointsList, checkpointsRewind, type Checkpoint, type RewindResult } from '@maocode/checkpoints/contracts'
import { Effect } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Checkpoints read the thread workspace (workspace-jj) or the project root (tools-core) and fork through threads. */
const profile = { capabilities: ['tools', 'workspace', 'checkpoints'] } as const

const where = (checkpoint: Checkpoint) =>
  checkpoint.kind === 'jj' ? `jj ${(checkpoint.jjChangeId ?? '').slice(0, 12)}` : `${checkpoint.fileCount} files${checkpoint.truncated ? ' (truncated)' : ''}`

const checkpointLine = (checkpoint: Checkpoint) =>
  `${checkpoint.id}\t${formats.isoTime(checkpoint.createdAt)}\tseq ${checkpoint.messageSeq}\t${where(checkpoint)}${checkpoint.label === null ? '' : `\t${checkpoint.label}`}`

const list = (options: { readonly thread: string; readonly limit: number | undefined }) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const input = options.limit === undefined ? { threadId: options.thread } : { threadId: options.thread, limit: options.limit }
        const checkpoints = yield* kernel.invoke(checkpointsList, input).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          checkpoints,
          checkpoints.length === 0
            ? out.line('no checkpoints yet; one is taken at the start of every agent turn.')
            : Effect.forEach(checkpoints, checkpoint => out.line(checkpointLine(checkpoint)), { discard: true }),
        )
      }),
    profile,
  )

const diff = (checkpointId: string) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const result = yield* kernel.invoke(checkpointsDiff, { checkpointId }).pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.gen(function* () {
            if (result.files.length === 0) yield* out.line('no file changed since this checkpoint.')
            for (const file of result.files) yield* out.line(`${file.change.padEnd(9)}${file.path}`)
            if (result.truncated) yield* out.status('more files changed than one page shows.')
            yield* out.line(`${result.conversation.newMessages}${result.conversation.truncated ? '+' : ''} message(s) after seq ${result.messageSeq}`)
          }),
        )
      }),
    profile,
  )

export interface RewindOptions {
  readonly checkpointId: string
  /** Neither flag means both: "undo the turn" is the files and the conversation together. */
  readonly files: boolean
  readonly conversation: boolean
  readonly yes: boolean
}

/** One line per half of a rewind, for the CLI and the REPL. */
export const rewindLines = (result: RewindResult): ReadonlyArray<string> => [
  ...(result.files === null
    ? []
    : [
        `files restored in ${result.files.workspacePath}: ${result.files.restored} put back, ${result.files.removed} removed${result.files.conflicted ? ' (conflicted: run `jj st` there)' : ''}`,
      ]),
  ...(result.conversation === null
    ? []
    : [
        `conversation forked at seq ${result.conversation.messageSeq}: continue in thread ${result.conversation.threadId} (${result.conversation.sourceThreadId} keeps its history)`,
      ]),
]

const rewind = (options: RewindOptions) =>
  withCliRuntime(
    ({ kernel }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const both = !options.files && !options.conversation
        const files = both || options.files
        const conversation = both || options.conversation
        const parts = [files ? 'files' : undefined, conversation ? 'conversation' : undefined].filter(part => part !== undefined).join(' and ')
        const accepted = yield* confirm({
          yes: options.yes,
          question: `Rewind the ${parts} to checkpoint ${options.checkpointId}? Files written after it are discarded.`,
          unattended: {
            message: `rewinding ${options.checkpointId} discards later work and needs confirmation`,
            hint: `Re-run with --yes, or look first with \`mao checkpoints diff ${options.checkpointId}\`.`,
          },
        })
        if (!accepted)
          return yield* cliErrors.failure(
            'rewind cancelled; nothing changed',
            `\`mao checkpoints diff ${options.checkpointId}\` shows what a rewind would undo.`,
          )
        const result = yield* kernel
          .invoke(checkpointsRewind, { checkpointId: options.checkpointId, files, conversation, confirm: true })
          .pipe(Effect.mapError(cliErrors.renderError))
        yield* render(
          result,
          Effect.forEach(rewindLines(result), line => out.line(line), { discard: true }),
        )
      }),
    profile,
  )

/** The checkpoint commands, grouped so the module has one export. */
export const checkpoints = { diff, list, rewind }
