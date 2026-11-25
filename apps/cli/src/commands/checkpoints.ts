import { checkpointsRewind, type RewindResult } from '@maocode/checkpoints/contracts'
import { Effect } from 'effect'
import { confirm } from '../confirm.ts'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

/** Checkpoints read the thread workspace (workspace-jj) or the project root (tools-core) and fork through threads. */
const profile = { capabilities: ['tools', 'workspace', 'checkpoints'] } as const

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
export const checkpoints = { rewind }
