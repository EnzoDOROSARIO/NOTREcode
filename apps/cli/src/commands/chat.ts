import { threadsCreate, threadsGet } from '@maocode/threads/contracts'
import { workspacesGet } from '@maocode/workspace-jj/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output, render } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'
import { turns } from '../turn.ts'
import { turnRender } from '../turn-render.ts'

export interface ChatOptions {
  /** A thread id, or `new` to create one titled from the message. */
  readonly thread: string
  readonly message: string
  readonly agent: string | undefined
  readonly model: string | undefined
  /** Approve every parked tool call without asking (`--yes`). */
  readonly yes: boolean
  /** `--workspace`: create the thread's JJ workspace when the thread is created. */
  readonly workspace: boolean
}

export const titleOf = (message: string) => {
  const line = message.trim().split('\n')[0] ?? ''
  const title = line.length === 0 ? 'untitled' : line
  return title.length <= 60 ? title : `${title.slice(0, 57)}...`
}

/** One turn: post the message, run the native loop, stream its text to stdout and its progress to stderr. */
export const runChat = (options: ChatOptions) => {
  if (options.workspace && options.thread !== 'new')
    return Effect.fail(
      cliErrors.failure(
        '--workspace creates a workspace together with a new thread',
        'Run `mao chat new "<text>" --workspace`, or create the workspace explicitly with `mao ops run workspaces.create` from another shell.',
        'invalid_value',
      ),
    )
  return withCliRuntime(
    ({ kernel, project }) =>
      Effect.gen(function* () {
        const out = yield* Output
        const threadId =
          options.thread === 'new'
            ? (yield* kernel.invoke(threadsCreate, { title: titleOf(options.message), project }).pipe(Effect.mapError(cliErrors.renderError))).id
            : (yield* kernel.invoke(threadsGet, { thread: options.thread }).pipe(Effect.mapError(cliErrors.renderError))).id

        if (options.workspace) {
          const workspace = yield* kernel
            .invoke(workspacesGet, { thread: threadId })
            .pipe(
              Effect.catch(error =>
                cliErrors.failure(
                  `thread ${threadId} was created without a JJ workspace (${error._tag})`,
                  'Enable the workspace built-in (plugins.builtin.workspace) or create one with `mao ops run workspaces.create`. The thread itself exists and is usable.',
                ),
              ),
            )
          yield* out.status(`workspace ${workspace.path}`)
        }

        const transcript = turns.transcript()
        const outcome = yield* turns.run({
          kernel,
          threadId,
          start: { _tag: 'message', parts: [{ _tag: 'Text', text: options.message }] },
          agent: options.agent,
          model: options.model,
          decide: turnRender.oneShotDecide({ yes: options.yes, interactive: true }),
          emit: turnRender.textRenderer(transcript.push),
        })
        const run = outcome.run
        yield* out.status(`run ${run.runId}: ${run.state}${run.reason === null ? '' : ` — ${run.reason}`}`)
        if (run.state === 'failed')
          return yield* cliErrors.failure(
            `the turn failed: ${run.reason ?? 'no reason recorded'}`,
            `Inspect it with \`mao runs show ${run.runId}\`. A retry asks for approval again; a new message starts a new turn.`,
          )
        yield* render(run, Effect.void)
      }),
    // Every capability (the full profile): `mao runs approve` resumes the turn on the same plugin set it pinned.
    { autoWorkspace: options.workspace },
  )
}
