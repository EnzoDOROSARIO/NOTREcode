import { runtimeInfo } from '@notrecode/runtime'
import { runsList } from '@notrecode/runs/contracts'
import { threadsArchive, threadsCreate, threadsGet, threadsPurge, ThreadTitles } from '@notrecode/threads/contracts'
import { workspacesCreate, workspacesGet } from '@notrecode/workspace-jj/contracts'
import { Effect } from 'effect'
import { Socket } from 'effect/socket'
import { callerOf } from '../caller.ts'
import { cliErrors } from '../errors.ts'
import { expandMentions } from '../mentions.ts'
import { Output, render } from '../output.ts'
import { projectPath } from '../project.ts'
import type { RemoteTarget } from '../remote-flags.ts'
import { ServerCalls, serverTarget } from '../remote.ts'
import { withCliRuntime, withCoreRuntime } from '../runtime.ts'
import { type ReplCalls, turns } from '../turn.ts'
import { turnRender } from '../turn-render.ts'

export interface ChatOptions {
  /** A thread id, or `new` to create one titled from the message. */
  readonly thread: string
  /** The message to post before the turn starts; absent with `--follow`. */
  readonly message: string | undefined
  readonly agent: string | undefined
  readonly model: string | undefined
  /** Approve every parked tool call without asking (`--yes`). */
  readonly yes: boolean
  /** `--permission-mode`: the thread's approval mode, set before the turn starts (what `-p` takes too). */
  readonly permissionMode: 'ask' | 'auto-edit' | 'full-access' | 'full-auto' | undefined
  /** `--workspace`: create the thread's JJ workspace when the thread is created. */
  readonly workspace: boolean
  /** `--title`: the new thread's title; absent titles it from the message's first line. */
  readonly title: string | undefined
  /** `--attach`: files sent with the message; images reach vision models and the artifact store keeps them. */
  readonly attach: ReadonlyArray<string>
  /** `--follow`: attach to the turn already running on the thread instead of starting one. */
  readonly follow: boolean
  /** `--after`: the cursor the last line this client saw carried; with `--follow`, the resume point. */
  readonly after: number | undefined
  /** `--remote` / `--remote-url` / `--server`: run the turn on a server, not in this process. */
  readonly target: RemoteTarget
}

/**
 * One turn on any connection: the same code drives this process's kernel and a server connection, so a remote turn sends
 * the same message, runs the same loop and renders the same text. `project` is where `@mentions` and `--attach` are read
 * here; `threadProject` is the project the new thread records on the side that owns it (the server's own for a remote call).
 */
/**
 * `--follow`: attach to the turn already running on a thread this process did not start, from the cursor another client
 * reached. Nothing is started and nothing is cancelled: this process is a reader, so it may come and go while the turn
 * runs wherever its driver holds it.
 */
const followTurn = (options: ChatOptions, calls: ReplCalls) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.message !== undefined)
      return yield* cliErrors.failure(
        '--follow attaches to a running turn and posts nothing',
        'Drop the message to watch the turn, or drop --follow to start a new one.',
        'invalid_value',
      )
    const threadId = (yield* calls.invoke(threadsGet, { thread: options.thread })).id
    // The newest turn on the thread, whatever state it is in. Asking only for the running ones is a race this command
    // cannot win: a turn that finishes between that check and the subscription loses nothing now, because the attach
    // ends on the run's durable journal, which still holds the terminal state it reached.
    const [running] = yield* calls.invoke(runsList, { kind: 'agent.turn', threadId, limit: 1 })
    if (running === undefined)
      return yield* cliErrors.failure(
        `no turn has started on thread ${threadId}`,
        `Start one with \`notre chat ${threadId} "<text>"\`, or list what it did with \`notre runs list --thread ${threadId}\`.`,
        'not_found',
      )
    yield* out.status(`following turn ${running.runId} (${running.state}) from cursor ${options.after ?? 'now'}`)
    const transcript = turns.transcript()
    const phase = yield* turnRender.progress
    const attached = yield* turnRender.withProgress(
      phase,
      turns.attach({
        kernel: calls,
        runId: running.runId,
        threadId,
        after: options.after,
        emit: turnRender.textRenderer(transcript.push, phase),
      }),
    )
    yield* out.status(`turn ${running.runId} ended: ${attached.state}${attached.reason === null ? '' : ` — ${attached.reason}`}`)
    yield* out.status(`resume with --after ${attached.cursor ?? options.after ?? 0}`)
  })

const chatTurn = (options: ChatOptions, calls: ReplCalls, project: string, threadProject: string | undefined) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.follow) return yield* followTurn(options, calls)
    if (options.message === undefined)
      return yield* cliErrors.failure(
        'a message is required unless --follow is given',
        'Run `notre chat <thread> "<text>"`, or `notre chat <thread> --follow` to attach to the turn already running there.',
        'invalid_value',
      )
    // Read before anything is created, so a bad path leaves no empty thread behind.
    const expanded = yield* expandMentions({ text: options.message, project, attach: options.attach })
    if (expanded.missing.length > 0)
      return yield* cliErrors.failure(
        `--attach names no readable file: ${expanded.missing.join(', ')}`,
        'Check the path (relative to the project) and retry; nothing was posted.',
        'invalid_value',
      )
    if (expanded.skipped.length > 0 && options.attach.length > 0)
      return yield* cliErrors.failure(
        `too large to attach: ${expanded.skipped.join(', ')}`,
        'Attach a file under 20 MiB, or mention its path in the message so the agent reads it with a tool.',
        'invalid_value',
      )
    const titled = { title: options.title ?? ThreadTitles.fromMessage(options.message) }
    const created = threadProject === undefined ? titled : { ...titled, project: threadProject }
    const threadId =
      options.thread === 'new' ? (yield* calls.invoke(threadsCreate, created)).id : (yield* calls.invoke(threadsGet, { thread: options.thread })).id

    if (options.workspace) {
      // A runtime this command did not boot (the one that wrote the command manifest, or the REPL's) has no auto-workspace
      // contribution, so a new thread may arrive without one: create it here instead of failing a workspace the user asked
      // for. It lands in the project the thread records — the server's own on a remote turn, so a remote `--workspace`
      // never touches this machine's copy.
      const fetched = calls.invoke(workspacesGet, { thread: threadId })
      const workspace = yield* (
        options.thread === 'new'
          ? fetched.pipe(Effect.catch(() => calls.invoke(workspacesCreate, { thread: threadId, project: threadProject ?? project })))
          : fetched
      ).pipe(
        Effect.catch(() =>
          cliErrors.failure(
            `thread ${threadId} was created without a JJ workspace`,
            `Enable the workspace built-in (plugins.builtin.workspace) or create one with \`notre workspaces create ${threadId}\`. The thread itself exists and is usable.`,
          ),
        ),
      )
      yield* out.status(`workspace ${workspace.path}`)
    }

    if (options.permissionMode !== undefined)
      // By id: the approvals policy is another plugin's (A1), and a runtime without it refuses the call by name.
      yield* calls
        .invokeEncoded('approvals.setMode', { level: 'thread', id: threadId, mode: options.permissionMode })
        .pipe(Effect.mapError(cliErrors.renderError))

    if (expanded.attached.length > 0) yield* out.status(`[attached ${expanded.attached.join(', ')}]`)
    const transcript = turns.transcript()
    const phase = yield* turnRender.progress
    let started = false
    // A turn refused before it started (an unknown agent, a model no one serves) leaves no thread this command created
    // for it (QA rerun 2026-12-12 N9): the thread holds only the message just sent, so it goes with the refusal.
    const discardCreated =
      options.thread === 'new'
        ? Effect.andThen(calls.invoke(threadsArchive, { thread: threadId }), calls.invoke(threadsPurge, { threads: [threadId], confirm: true })).pipe(
            Effect.catch(() => out.status(`thread ${threadId} was left behind; \`notre threads archive ${threadId}\` hides it`)),
          )
        : Effect.void
    const outcome = yield* turnRender
      .withProgress(
        phase,
        turns.run({
          kernel: calls,
          threadId,
          start: { _tag: 'message', parts: expanded.parts, attachments: expanded.attachments },
          agent: options.agent,
          model: options.model,
          decide: turnRender.oneShotDecide({ yes: options.yes, interactive: true }),
          emit: turnRender.textRenderer(transcript.push, phase),
          onRun: () =>
            Effect.sync(() => {
              started = true
            }),
        }),
      )
      .pipe(Effect.tapError(() => (started ? Effect.void : discardCreated)))
    const run = outcome.run
    yield* out.status(`run ${run.runId}: ${run.state}${run.reason === null ? '' : ` — ${run.reason}`}`)
    // `runs.pause` records no reason, and a budget at its pause threshold is the usual cause.
    if (run.state === 'paused')
      yield* out.status(
        `held: \`notre budgets status\` shows a budget that paused it; \`notre runs resume ${run.runId}\` continues it once the hold is lifted.`,
      )
    if (run.state === 'failed')
      return yield* cliErrors.failure(
        `the turn failed: ${run.reason ?? 'no reason recorded'}`,
        `Inspect it with \`notre runs show ${run.runId}\`: the reason above names the way out. A new message starts a new turn.`,
      )
    yield* render(run, Effect.void)
  })

/**
 * A remote chat drives one WebSocket connection for both calls and streams: the turn subscribes to `agent.events` and
 * then starts the run on that same ordered connection, so no delta can be posted between the two (an HTTP call beside a
 * separate stream can win that race).
 */
const remoteChat = (options: ChatOptions & { readonly target: Extract<RemoteTarget, { readonly _tag: 'Remote' }> }) =>
  withCoreRuntime(
    () =>
      Effect.gen(function* () {
        const localProject = yield* projectPath.pipe(Effect.mapError(cliErrors.renderError))
        const server = yield* serverTarget({ url: options.target.url, server: options.target.server })
        const sdk = yield* Effect.promise(() => import('@notrecode/sdk/client'))
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const connection = yield* sdk
              .remoteConnection(ServerCalls.webSocketUrl(server.url), { token: server.token, client: server.client })
              .pipe(Effect.provide(Socket.layerWebSocketConstructorGlobal))
            const info = yield* connection.invoke(runtimeInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
            return yield* chatTurn(options, connection, localProject, info.project ?? undefined)
          }),
        )
      }),
    { pluginLoad: 'off' },
  )

/** One turn: post the message, run the native loop, stream its text to stdout and its progress to stderr. */
export const runChat = (options: ChatOptions) => {
  // A named server is the flag this client already holds; `--remote-url` and `--remote` name their own target.
  const there = options.target._tag === 'Remote' && options.target.server !== undefined ? ` --server ${options.target.server}` : ''
  if (options.title !== undefined && options.thread !== 'new') {
    // A thread's title is written once, when the thread is created; changing it afterwards is a rename (`threads.rename`).
    return Effect.fail(
      cliErrors.failure(
        '--title names a new thread',
        `Run \`notre chat new "<text>" --title "<title>"${there}\`, or rename this thread with \`notre threads rename ${options.thread} "<title>"${there}\`.`,
        'invalid_value',
      ),
    )
  }
  if (options.workspace && options.thread !== 'new') {
    return Effect.fail(
      cliErrors.failure(
        '--workspace creates a workspace together with a new thread',
        `Run \`notre chat new "<text>" --workspace${there}\`, or create the workspace explicitly with \`notre workspaces create ${options.thread}${there}\` from another shell.`,
        'invalid_value',
      ),
    )
  }
  if (options.target._tag === 'Remote') return remoteChat({ ...options, target: options.target })
  return withCliRuntime(
    ({ kernel, project }) => chatTurn(options, callerOf(kernel), project, project),
    // Every capability (the full profile): `notre runs approve` resumes the turn on the same plugin set it pinned.
    // `--follow` is a reader: it boots without boot recovery, so watching a turn never takes it over.
    { autoWorkspace: options.workspace, recoverRuns: options.follow ? false : undefined },
  )
}
