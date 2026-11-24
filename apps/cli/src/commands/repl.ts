import { agentInterrupt, agentSteer, agentsList, contextCompact } from '@maocode/agent-loop/contracts'
import { agentMode, agentPlanApprove } from '@maocode/agent-loop/modes'
import { checkpointsList, checkpointsRewind } from '@maocode/checkpoints/contracts'
import { type Kernel } from '@maocode/kernel'
import { modelsList } from '@maocode/models/contracts'
import { runsGet } from '@maocode/runs/contracts'
import { type Runtime, runtimeInfo, type Secrets, TriggersRuntime } from '@maocode/runtime'
import { messagesList, threadsCreate, threadsFork, threadsGet, threadsList } from '@maocode/threads/contracts'
import { threadsHandoff } from '@maocode/handoff/contracts'
import { shellRun } from '@maocode/tools-core/contracts'
import { Cause, Deferred, Effect, Fiber, FileSystem, Option, Path, Queue, Ref, Stdio, Stream, Terminal } from 'effect'
import { commandTable, replCommands } from '../command-table.ts'
import { cliErrors, type CliFailure } from '../errors.ts'
import { generatedFor } from '../exposed/load.ts'
import { exposedManifest } from '../exposed/manifest.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { type EditorKey, type EditorState, lineEditor } from '../line-editor.ts'
import { expandMentions } from '../mentions.ts'
import { Output } from '../output.ts'
import { type CliRequirements, SharedRuntime, type SharedRuntimeShape, withCliRuntime } from '../runtime.ts'
import { turns, type TurnOutcome } from '../turn.ts'
import { turnRender } from '../turn-render.ts'
import { titleOf } from './chat.ts'
import { rewindLines } from './checkpoints.ts'

export interface ReplOptions {
  readonly agent: string | undefined
  readonly model: string | undefined
  /** Open this thread instead of starting a new one with the first message. */
  readonly thread: string | undefined
  /** `mao "<prompt>"` on a terminal: the first message. */
  readonly initialPrompt: string | undefined
}

interface Session {
  readonly threadId: string | null
  readonly agent: string | undefined
  readonly model: string | undefined
  /** The last turn's run: `/approve`, `/reject` and `/interrupt` act on it. */
  readonly runId: string | null
}

const historyLimit = 1_000

/** How the REPL reads what is typed: slash arguments, and a line typed while a turn runs. */
export class ReplInput {
  /** Splits a slash command's arguments like a shell would for simple quoting: words, "double" and 'single' quotes. */
  static readonly splitWords = (text: string): ReadonlyArray<string> =>
    [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)].map(match => match[1] ?? match[2] ?? match[3] ?? '')

  /**
   * A line typed while a turn runs: plain text steers at the turn's next step; `/now <text>` interrupts what is in flight
   * and starts the next step with it. Anything else starting with `/` waits until the turn is over.
   */
  static readonly steerLine = (line: string): { readonly mode: 'next-step' | 'now'; readonly text: string } | undefined => {
    const trimmed = line.trim()
    if (trimmed.length === 0) return undefined
    const now = /^\/now\s+(.+)$/su.exec(trimmed)
    if (now?.[1] !== undefined) return { mode: 'now', text: now[1].trim() }
    if (trimmed.startsWith('/') || trimmed.startsWith('!')) return undefined
    return { mode: 'next-step', text: trimmed }
  }
}

/** Slash names the REPL completes: its own commands, then the table's top-level commands it can run in-process. */
const slashNames = [
  ...replCommands.map(command => `/${command.name}`),
  ...new Set(
    commandTable.filter(entry => entry.repl !== false && entry.hidden !== true && entry.path.length > 0).map(entry => `/${entry.path.split(' ')[0] ?? ''}`),
  ),
]

/** What is typed next: a line, or the end of input (Ctrl-D, closed stdin, Ctrl-C twice, /exit). */
type Read = Option.Option<string>

/**
 * Keys from Effect's `Terminal` (raw mode while the REPL runs). The default terminal ends its key queue on Ctrl-C,
 * Ctrl-D and Esc; the REPL wants those as keys, so it reopens the reader after a quit key and ends only on real EOF.
 */
const keyFeed = Effect.gen(function* () {
  const terminal = yield* Terminal.Terminal
  // audit-justified unbounded-queue: keystrokes arrive at human speed and the editor drains them as they come
  const keys = yield* Queue.unbounded<EditorKey, Cause.Done>()
  const pump = Effect.gen(function* () {
    while (true) {
      const last = yield* Effect.scoped(
        Effect.gen(function* () {
          const input = yield* terminal.readInput
          let latest: EditorKey | undefined
          while (true) {
            const next = yield* Queue.take(input).pipe(Effect.option)
            if (Option.isNone(next)) return latest
            latest = { input: Option.getOrUndefined(next.value.input), name: next.value.key.name, ctrl: next.value.key.ctrl, meta: next.value.key.meta }
            yield* Queue.offer(keys, latest)
          }
        }),
      )
      const quitKey = last !== undefined && (last.name === 'escape' || (last.ctrl && (last.name === 'c' || last.name === 'd')))
      if (!quitKey) return yield* Queue.end(keys)
    }
  })
  yield* Effect.forkScoped(pump)
  return keys
})

/** One REPL: a durable thread, turns streamed as they run, approvals answered with /approve, everything else a slash command. */
export const runRepl = (options: ReplOptions) =>
  withCliRuntime(({ kernel, runtime, project }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const out = yield* Output
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const stdio = yield* Stdio.Stdio
        const shared: SharedRuntimeShape = { services: { kernel, runtime, project }, context: yield* Effect.context<Kernel | Runtime | Secrets>() }
        const session = yield* Ref.make<Session>({ threadId: null, agent: options.agent, model: options.model, runId: null })
        // A plugin reloaded while the REPL is open changes the generated commands; `/help` and `mao --help` see it.
        yield* Effect.forkScoped(exposedManifest.follow(kernel))
        // Triggers fire while the REPL is open (`plugins.builtin.triggers.config.supervise`); one supervisor per process.
        if (TriggersRuntime.supervise(runtime.config) && (yield* kernel.operations).some(operation => operation.id === 'triggers.run'))
          yield* Effect.forkScoped(
            kernel.streamEncoded('triggers.run', {}).pipe(
              Stream.runDrain,
              Effect.catchCause(cause => Effect.logDebug('the trigger supervisor stopped; mao triggers run restarts it', cause)),
            ),
          )
        if (options.thread !== undefined) {
          const thread = yield* kernel.invoke(threadsGet, { thread: options.thread }).pipe(Effect.mapError(cliErrors.renderError))
          yield* Ref.update(session, current => ({ ...current, threadId: thread.id }))
        }

        const historyFile = path.join(runtime.config.home, 'history')
        const saved = yield* fs.readFileString(historyFile).pipe(Effect.orElseSucceed(() => ''))
        const history = saved
          .split('\n')
          .filter(line => line.length > 0)
          .slice(-historyLimit)
        const remember = (line: string) =>
          line.trim().length === 0
            ? Effect.void
            : fs.writeFileString(historyFile, `${line.replaceAll('\n', ' ')}\n`, { flag: 'a', mode: 0o600 }).pipe(Effect.ignore)

        const raw = yield* stdio.stdinIsTerminal
        const keys = raw ? yield* keyFeed : undefined
        const editor = yield* Ref.make<EditorState>(lineEditor.empty(history))
        const prompt = Effect.map(Ref.get(session), current => (current.threadId === null ? 'mao › ' : `mao ${current.threadId.slice(0, 8)} › `))

        /** Raw mode: the line editor. Line mode (pipes, `mao repl` without a terminal): Terminal.readLine. */
        const readLine: Effect.Effect<Read> = Effect.gen(function* () {
          const shown = yield* prompt
          if (keys === undefined) {
            yield* out.diagnostic(shown)
            const terminal = yield* Terminal.Terminal
            return yield* terminal.readLine.pipe(
              Effect.map(Option.some),
              Effect.orElseSucceed(() => Option.none<string>()),
            )
          }
          yield* out.diagnostic(lineEditor.render(shown, yield* Ref.get(editor)))
          while (true) {
            const key = yield* Queue.take(keys).pipe(Effect.option)
            if (Option.isNone(key)) return Option.none<string>()
            const step = lineEditor.step(yield* Ref.get(editor), key.value)
            yield* Ref.set(editor, step.state)
            switch (step.action._tag) {
              case 'Submit':
                yield* out.diagnostic('\n')
                return Option.some(step.action.line)
              case 'Exit':
                yield* out.diagnostic('\n')
                return Option.none<string>()
              case 'ArmExit':
                yield* out.diagnostic(`\n(Ctrl-C again to leave; threads and runs stay)\n${lineEditor.render(shown, step.state)}`)
                break
              case 'Complete': {
                const completed = lineEditor.complete(step.state, step.state.buffer.startsWith('/') ? slashNames : [])
                yield* Ref.set(editor, completed)
                yield* out.diagnostic(lineEditor.render(shown, completed))
                break
              }
              case 'Redraw':
                yield* out.diagnostic(lineEditor.render(shown, step.state))
                break
              case 'None':
                break
            }
          }
        }).pipe(Effect.provideService(Terminal.Terminal, yield* Terminal.Terminal))

        /**
         * Runs a turn in the foreground. On a terminal, Ctrl-C interrupts it (`agent.interrupt`, then the run ends
         * `cancelled`); a second Ctrl-C while that settles leaves the REPL. Approvals park the run: /approve answers.
         */
        const foreground = (turn: Effect.Effect<TurnOutcome, CliFailure, Output | Stdio.Stdio | Terminal.Terminal>) =>
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(turn, { startImmediately: true })
            if (keys === undefined) return { leave: false, exit: yield* Fiber.await(fiber) }
            const leave = yield* Deferred.make<void>()
            /** Typed while the turn runs: Enter steers it (`agent.steer`), so the next message never waits for the turn to end. */
            const steer = (line: string) =>
              Effect.gen(function* () {
                const parsed = ReplInput.steerLine(line)
                const runId = (yield* Ref.get(session)).runId
                if (parsed === undefined || runId === null) return yield* out.status('[type a message to steer the turn, or /now <message> to interrupt it]')
                const steered = yield* kernel.invoke(agentSteer, { runId, text: parsed.text, mode: parsed.mode }).pipe(Effect.mapError(cliErrors.renderError))
                yield* out.status(
                  parsed.mode === 'now'
                    ? '[steer sent: interrupting the current step]'
                    : `[steer sent: ${steered.delivered === 'new-run' ? 'it starts the next turn' : 'read at the next step'}]`,
                )
              }).pipe(Effect.catch(error => out.status(`[steer failed: ${error.message}; hint: ${error.hint}]`)))
            const watcher = yield* Effect.forkChild(
              Effect.gen(function* () {
                let pressed = 0
                let typed = ''
                while (true) {
                  const key = yield* Queue.take(keys).pipe(Effect.option)
                  if (Option.isNone(key)) return yield* Deferred.succeed(leave, undefined)
                  if (key.value.name === 'return' || key.value.name === 'enter') {
                    yield* out.diagnostic('\n')
                    yield* steer(typed)
                    typed = ''
                    continue
                  }
                  if (key.value.name === 'backspace') {
                    typed = typed.slice(0, -1)
                    yield* out.diagnostic(`\r\u001b[K› ${typed}`)
                    continue
                  }
                  if (!key.value.ctrl && !key.value.meta && key.value.input !== undefined && key.value.input.length > 0 && key.value.input >= ' ') {
                    typed += key.value.input
                    yield* out.diagnostic(typed.length === key.value.input.length ? `\n› ${typed}` : key.value.input)
                    continue
                  }
                  if (!(key.value.ctrl && key.value.name === 'c')) continue
                  pressed += 1
                  if (pressed > 1) return yield* Deferred.succeed(leave, undefined)
                  yield* out.status('\n[interrupting the turn… Ctrl-C again to leave the REPL]')
                  yield* Effect.forkChild(Fiber.interrupt(fiber))
                }
              }),
            )
            const result = yield* Effect.raceFirst(
              Effect.map(Fiber.await(fiber), exit => ({ leave: false, exit })),
              Effect.map(Deferred.await(leave), () => ({ leave: true, exit: undefined })),
            )
            yield* Fiber.interrupt(watcher)
            return result
          })

        const report = (outcome: TurnOutcome) =>
          Effect.gen(function* () {
            const run = outcome.run
            yield* Ref.update(session, current => ({ ...current, runId: run.runId }))
            if (run.state === 'waitingApproval' && run.pendingApproval !== null)
              return yield* out.status(`⏸ approval needed: ${run.pendingApproval.reason}\n  /approve to run it, /reject [reason] to refuse (run ${run.runId})`)
            if (run.state === 'failed') return yield* out.status(`✗ the turn failed: ${run.reason ?? 'no reason recorded'} (mao runs show ${run.runId})`)
            if (run.state === 'cancelled') return yield* out.status(`■ the turn was cancelled (run ${run.runId})`)
          })

        /** Follows a turn and prints it; returns true when the user asked to leave during it. */
        const drive = (start: Parameters<typeof turns.run>[0]['start'], threadId: string) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(session)
            const transcript = turns.transcript()
            const result = yield* foreground(
              turns.run({
                kernel,
                threadId,
                start,
                agent: current.agent,
                model: current.model,
                decide: () => Effect.succeed('park' as const),
                emit: turnRender.textRenderer(transcript.push),
                onRun: runId => Ref.update(session, state => ({ ...state, runId })),
              }),
            )
            if (result.exit !== undefined) {
              if (result.exit._tag === 'Success') yield* report(result.exit.value)
              else {
                const failure = Cause.findErrorOption(result.exit.cause)
                if (Option.isSome(failure)) yield* out.status(`error: ${failure.value.message}\nhint: ${failure.value.hint}`)
                else if (Cause.hasInterruptsOnly(result.exit.cause)) yield* out.status('■ interrupted')
              }
            }
            return result.leave
          })

        const send = (text: string) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(session)
            const threadId =
              current.threadId ??
              (yield* kernel.invoke(threadsCreate, { title: titleOf(text), project }).pipe(
                Effect.mapError(cliErrors.renderError),
                Effect.map(thread => thread.id),
              ))
            if (current.threadId === null) {
              yield* Ref.update(session, state => ({ ...state, threadId }))
              yield* out.status(`[thread ${threadId}]`)
            }
            const expanded = yield* expandMentions({ text, project })
            if (expanded.attached.length > 0) yield* out.status(`[attached ${expanded.attached.join(', ')}]`)
            if (expanded.skipped.length > 0) yield* out.status(`[too large to attach: ${expanded.skipped.join(', ')}; the agent can read them]`)
            return yield* drive({ _tag: 'message', parts: expanded.parts, attachments: expanded.attachments }, threadId)
          })

        const answer = (kind: 'approve' | 'reject', reason: string | undefined) =>
          Effect.gen(function* () {
            const current = yield* Ref.get(session)
            if (current.runId === null || current.threadId === null) return yield* Effect.as(out.status('no run is waiting; send a message first.'), false)
            const run = yield* kernel.invoke(runsGet, { runId: current.runId }).pipe(Effect.mapError(cliErrors.renderError))
            if (run.state !== 'waitingApproval') return yield* Effect.as(out.status(`run ${run.runId} is ${run.state}, not waiting for approval.`), false)
            return yield* drive({ _tag: 'answer', runId: run.runId, answer: kind, reason }, current.threadId)
          })

        /** `/runs list`, `/ops describe x`…: the table command, run in this REPL's runtime (no second boot, no recovery race). */
        const tableCommand = (words: ReadonlyArray<string>): Effect.Effect<void, never, CliRequirements> =>
          Effect.gen(function* () {
            const [first] = words
            const generated = yield* generatedFor.current.pipe(Effect.provideService(SharedRuntime, shared))
            const entries = [...commandTable, ...exposedPlan.entries(generated.commands)].filter(candidate => candidate.hidden !== true)
            // The longest path the words start with (`/runs list` is not `/runs watch`), else any command of the group.
            const matched = entries
              .filter(candidate => candidate.path.split(' ').every((word, index) => words[index] === word))
              .toSorted((left, right) => right.path.length - left.path.length)[0]
            const entry = matched ?? entries.find(candidate => candidate.path.split(' ')[0] === first)
            if (entry === undefined) return yield* out.status(`unknown command /${words.join(' ')}; /help lists what you can run.`)
            if (entry.repl === false) return yield* out.status(`/${entry.path} cannot run inside the REPL; run \`mao ${entry.path}\` in another shell.`)
            const { runMain } = yield* Effect.promise(() => import('../cli.ts'))
            yield* runMain(words).pipe(Effect.provideService(SharedRuntime, shared))
          })

        const help = Effect.gen(function* () {
          for (const command of replCommands) yield* out.line(`${command.usage.padEnd(28)}${command.summary}`)
          yield* out.line(`${'!<command>'.padEnd(28)}Run a shell command in the project (shell.run).`)
          yield* out.line(`${'@path'.padEnd(28)}Attach a file's content to your message.`)
          yield* out.line('')
          yield* out.line('Every command runs as /<command> too:')
          const generated = yield* generatedFor.current.pipe(Effect.provideService(SharedRuntime, shared))
          for (const entry of [...commandTable, ...exposedPlan.entries(generated.commands)])
            if (entry.repl !== false && entry.hidden !== true && entry.path.length > 0) yield* out.line(`  /${entry.path.padEnd(26)}${entry.summary}`)
        })

        const pickFrom = <A>(label: string, list: ReadonlyArray<A>, render: (item: A) => string) =>
          list.length === 0 ? out.line(`no ${label}.`) : Effect.forEach(list, item => out.line(render(item)), { discard: true })

        /** Returns true to leave the REPL. */
        const slash = (line: string) =>
          Effect.gen(function* () {
            const words = ReplInput.splitWords(line.slice(1))
            const [name, ...rest] = words
            const argument = rest.join(' ')
            const current = yield* Ref.get(session)
            switch (name) {
              case undefined:
              case 'help':
                yield* help
                return false
              case 'exit':
              case 'quit':
                return true
              case 'new':
                if (argument.length === 0) {
                  yield* Ref.update(session, state => ({ ...state, threadId: null, runId: null }))
                  yield* out.status('[new thread: it starts with your next message]')
                  return false
                }
                {
                  const thread = yield* kernel.invoke(threadsCreate, { title: argument, project }).pipe(Effect.mapError(cliErrors.renderError))
                  yield* Ref.update(session, state => ({ ...state, threadId: thread.id, runId: null }))
                  yield* out.status(`[thread ${thread.id}: ${thread.title}]`)
                }
                return false
              case 'threads':
                if (rest.length > 0) break
                {
                  const page = yield* kernel.invoke(threadsList, { project, limit: 20 }).pipe(Effect.mapError(cliErrors.renderError))
                  yield* pickFrom(
                    'threads in this project yet',
                    page.threads,
                    thread => `${thread.id === current.threadId ? '*' : ' '} ${thread.id}\t${thread.title}`,
                  )
                }
                return false
              case 'switch': {
                if (argument.length === 0) {
                  yield* out.status('usage: /switch <threadId> (/threads lists them)')
                  return false
                }
                const thread = yield* kernel.invoke(threadsGet, { thread: argument }).pipe(Effect.mapError(cliErrors.renderError))
                yield* Ref.update(session, state => ({ ...state, threadId: thread.id, runId: null }))
                const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 10, order: 'desc' }).pipe(Effect.mapError(cliErrors.renderError))
                yield* out.status(`[thread ${thread.id}: ${thread.title}]`)
                for (const message of [...page.messages].reverse()) {
                  const text = message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])).join(' ')
                  if (text.length > 0) yield* out.line(`${message.author.kind}: ${text}`)
                }
                return false
              }
              case 'model':
                if (argument.length > 0) {
                  yield* Ref.update(session, state => ({ ...state, model: argument }))
                  yield* out.status(`[model ${argument} for the next turns]`)
                  return false
                }
                yield* pickFrom(
                  'models',
                  yield* kernel.invoke(modelsList, {}).pipe(Effect.mapError(cliErrors.renderError)),
                  model => `${model.id === current.model ? '*' : ' '} ${model.id}${model.available ? '' : '\t(no account configured)'}`,
                )
                return false
              case 'agent':
                if (argument.length > 0) {
                  yield* Ref.update(session, state => ({ ...state, agent: argument }))
                  yield* out.status(`[agent ${argument} for the next turns]`)
                  return false
                }
                yield* pickFrom(
                  'agents',
                  yield* kernel.invoke(agentsList, {}).pipe(Effect.mapError(cliErrors.renderError)),
                  agent =>
                    `${agent.id === (current.agent ?? '') || (current.agent === undefined && agent.isDefault) ? '*' : ' '} ${agent.id}\t${agent.model ?? '(default model)'}\t${agent.description}`,
                )
                return false
              case 'approve':
                return yield* answer('approve', undefined)
              case 'reject':
                return yield* answer('reject', argument.length === 0 ? undefined : argument)
              case 'steer':
              case 'now': {
                const text = (name === 'steer' ? argument.replace(/^--now\s+/u, '') : argument).trim()
                const mode = name === 'now' || argument.startsWith('--now ') ? ('now' as const) : ('next-step' as const)
                if (current.runId === null || text.length === 0) {
                  yield* out.status('usage: /steer [--now] <message> (or /now <message>) while a turn is running or parked.')
                  return false
                }
                const steered = yield* kernel.invoke(agentSteer, { runId: current.runId, text, mode }).pipe(Effect.mapError(cliErrors.renderError))
                yield* Ref.update(session, state => ({ ...state, runId: steered.runId }))
                yield* out.status(
                  steered.delivered === 'new-run'
                    ? `[the turn had ended; run ${steered.runId} answers it: \`mao runs watch ${steered.runId}\`]`
                    : `[steer ${mode === 'now' ? 'sent now' : 'queued for the next step'}]`,
                )
                return false
              }
              case 'interrupt':
                if (current.runId === null) yield* out.status('no turn to interrupt.')
                else {
                  const stopped = yield* kernel
                    .invoke(agentInterrupt, { runId: current.runId, reason: 'interrupted from the REPL' })
                    .pipe(Effect.mapError(cliErrors.renderError))
                  yield* out.status(`[run ${stopped.runId}: ${stopped.state}]`)
                }
                return false
              case 'rewind': {
                if (current.threadId === null) {
                  yield* out.status('no thread yet; send a message first.')
                  return false
                }
                if (argument.length === 0) {
                  const list = yield* kernel.invoke(checkpointsList, { threadId: current.threadId, limit: 20 }).pipe(Effect.mapError(cliErrors.renderError))
                  yield* pickFrom(
                    'checkpoints in this thread yet (one is taken at every turn start)',
                    list,
                    checkpoint => `${checkpoint.id}\tseq ${checkpoint.messageSeq}\t${new Date(checkpoint.createdAt).toISOString()}`,
                  )
                  if (list.length > 0) yield* out.status('/rewind <id> restores the files and continues in a fork at that point.')
                  return false
                }
                // Typing the id is the confirmation: the source thread keeps its history, so the conversation half is reversible.
                const result = yield* kernel
                  .invoke(checkpointsRewind, { checkpointId: argument, files: true, conversation: true, confirm: true })
                  .pipe(Effect.mapError(cliErrors.renderError))
                for (const line of rewindLines(result)) yield* out.status(`[${line}]`)
                const forked = result.conversation
                if (forked !== null) yield* Ref.update(session, state => ({ ...state, threadId: forked.threadId, runId: null }))
                return false
              }
              case 'fork': {
                if (current.threadId === null) {
                  yield* out.status('no thread yet; send a message first.')
                  return false
                }
                const atSeq = argument.length === 0 ? undefined : Number(argument)
                if (atSeq !== undefined && !(Number.isSafeInteger(atSeq) && atSeq >= 0)) {
                  yield* out.status('usage: /fork [seq] (a message seq from /tree or /threads messages; omitted: every message)')
                  return false
                }
                const forked = yield* kernel
                  .invoke(threadsFork, atSeq === undefined ? { threadId: current.threadId } : { threadId: current.threadId, atSeq })
                  .pipe(Effect.mapError(cliErrors.renderError))
                yield* Ref.update(session, state => ({ ...state, threadId: forked.id, runId: null }))
                yield* out.status(
                  `[forked at seq ${forked.forkedFrom?.seq ?? 0}: now in ${forked.id} · /tree shows the branches · /switch ${current.threadId} goes back]`,
                )
                return false
              }
              case 'tree':
              case 'diff':
                if (current.threadId === null) {
                  yield* out.status('no thread yet; send a message first.')
                  return false
                }
                yield* tableCommand(['threads', name, current.threadId, ...rest])
                return false
              case 'handoff': {
                const [agent, mode = 'summarize', ...noteWords] = rest
                if (current.threadId === null || agent === undefined || (mode !== 'summarize' && mode !== 'continue')) {
                  yield* out.status(
                    current.threadId === null
                      ? 'no thread yet; send a message first.'
                      : 'usage: /handoff <agent> [summarize|continue] [note] (/agent lists the agents: native ones, claude-code, codex…)',
                  )
                  return false
                }
                const note = noteWords.join(' ')
                const handed = yield* kernel
                  .invoke(threadsHandoff, {
                    threadId: current.threadId,
                    to: current.model === undefined ? { agent } : { agent, model: current.model },
                    mode,
                    run: false,
                    ...(note.length === 0 ? {} : { note }),
                  })
                  .pipe(Effect.mapError(cliErrors.renderError))
                yield* Ref.update(session, state => ({ ...state, threadId: handed.handoff.threadId, runId: null, agent }))
                yield* out.status(
                  mode === 'summarize'
                    ? `[handoff: ${agent} continues in ${handed.handoff.threadId} from a brief of ${handed.handoff.throughSeq} message(s) · /switch ${current.threadId} goes back]`
                    : `[handoff: ${agent} continues this thread with its history · /handoff <agent> continue switches again]`,
                )
                return yield* drive({ _tag: 'message', parts: [] }, handed.handoff.threadId)
              }
              case 'compact':
                if (current.threadId === null) yield* out.status('no thread yet; send a message first.')
                else {
                  const compacted = yield* kernel
                    .invoke(contextCompact, {
                      threadId: current.threadId,
                      force: true,
                      ...(current.agent === undefined ? {} : { agent: current.agent }),
                      ...(current.model === undefined ? {} : { model: current.model }),
                    })
                    .pipe(Effect.mapError(cliErrors.renderError))
                  yield* out.status(compacted.compacted ? `[compacted: ${compacted.tokensBefore} → ${compacted.tokensAfter} tokens]` : '[nothing to compact]')
                }
                return false
              case 'plan': {
                if (argument === 'approve') {
                  if (current.threadId === null) {
                    yield* out.status('no thread yet: /plan, then describe the task, and approve the plan it answers with.')
                    return false
                  }
                  const approved = yield* kernel
                    .invoke(agentPlanApprove, {
                      threadId: current.threadId,
                      run: false,
                      ...(current.agent === undefined ? {} : { agent: current.agent }),
                    })
                    .pipe(Effect.mapError(cliErrors.renderError))
                  yield* out.status(`[plan approved: build mode, the plan is your instruction (seq ${approved.messageSeq})]`)
                  return yield* drive({ _tag: 'message', parts: [] }, current.threadId)
                }
                if (argument !== '' && argument !== 'off') {
                  yield* out.status('usage: /plan (read-only planning), /plan approve (build it), /plan off (back to build)')
                  return false
                }
                const threadId =
                  current.threadId ??
                  (yield* kernel.invoke(threadsCreate, { title: 'Plan', project }).pipe(
                    Effect.mapError(cliErrors.renderError),
                    Effect.map(thread => thread.id),
                  ))
                if (current.threadId === null) yield* Ref.update(session, state => ({ ...state, threadId }))
                const switched = yield* kernel
                  .invoke(agentMode, { threadId, mode: argument === 'off' ? 'build' : 'plan' })
                  .pipe(Effect.mapError(cliErrors.renderError))
                yield* out.status(
                  switched.mode === 'plan'
                    ? '[plan mode: the agent only reads and answers with a plan · /plan approve builds it · /plan off]'
                    : '[build mode: every tool again]',
                )
                return false
              }
              case 'context':
                if (current.threadId === null) {
                  yield* out.status('no thread yet; send a message first.')
                  return false
                }
                yield* tableCommand(['context', current.threadId])
                return false
              case 'status': {
                const info = yield* kernel.invoke(runtimeInfo, {}).pipe(Effect.mapError(cliErrors.renderError))
                yield* out.line(`thread  ${current.threadId ?? '(new with the next message)'}`)
                yield* out.line(`run     ${current.runId ?? '(none yet)'}`)
                yield* out.line(`agent   ${current.agent ?? '(default)'} · model ${current.model ?? '(agent default)'}`)
                yield* out.line(`project ${info.project ?? project} · home ${info.home} · approvals ${info.approvals}`)
                return false
              }
            }
            yield* tableCommand(words)
            return false
          })

        const shell = (command: string) =>
          Effect.gen(function* () {
            const result = yield* kernel.invoke(shellRun, { command }).pipe(Effect.mapError(cliErrors.renderError))
            if (result._tag === 'Started') return yield* out.status(`[background job ${result.jobId}]`)
            if (result.stdout.length > 0) yield* out.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`)
            if (result.stderr.length > 0) yield* out.diagnostic(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`)
            if (result.exitCode !== 0) yield* out.status(`[exit ${result.exitCode ?? result.status}]`)
          })

        /** One input line; returns true to leave. A failing command prints its error and the REPL goes on. */
        const handle = (line: string) =>
          Effect.gen(function* () {
            const trimmed = line.trim()
            if (trimmed.length === 0) return false
            if (trimmed.startsWith('/')) return yield* slash(trimmed)
            if (trimmed.startsWith('!')) {
              yield* shell(trimmed.slice(1).trim())
              return false
            }
            return yield* send(line)
          }).pipe(
            Effect.catch(error =>
              Effect.as(
                Effect.flatMap(Effect.succeed(cliErrors.renderError(error)), failure => out.status(`error: ${failure.message}\nhint: ${failure.hint}`)),
                false,
              ),
            ),
          )

        const opened = yield* Ref.get(session)
        yield* out.status(
          `maocode REPL · ${opened.threadId === null ? 'new thread with your first message' : `thread ${opened.threadId}`} · /help for commands · Ctrl-D to leave`,
        )
        let leave = options.initialPrompt === undefined ? false : yield* handle(options.initialPrompt)
        while (!leave) {
          const read = yield* readLine
          if (Option.isNone(read)) break
          yield* remember(read.value)
          leave = yield* handle(read.value)
        }
        const last = yield* Ref.get(session)
        if (last.runId !== null) {
          const run = yield* kernel.invoke(runsGet, { runId: last.runId }).pipe(Effect.option)
          if (Option.isSome(run) && run.value.state === 'waitingApproval')
            yield* out.status(`run ${last.runId} still waits for approval: \`mao runs approve ${last.runId}\` from any shell.`)
        }
        if (last.threadId !== null) yield* out.status(`bye — continue with \`mao repl --resume ${last.threadId}\` or \`mao -c -p "<prompt>"\`.`)
      }),
    ),
  )
