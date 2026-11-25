import { Kernel } from '@maocode/kernel'
import { type Message, messagesList } from '@maocode/threads/contracts'
import { workspacesDiff } from '@maocode/workspace-jj/contracts'
import { Effect, Option, Schema } from 'effect'
import type { ChangeSet, CommandRun, DiffFile } from './contracts.ts'
import { parseGitPatch } from './diff.ts'
import { EnvelopeScopes } from './scope.ts'

const StepMeta = Schema.Struct({ runId: Schema.String })
const decodeStep = Schema.decodeUnknownOption(StepMeta)
const ShellResult = Schema.Struct({ _tag: Schema.Literal('Completed'), exitCode: Schema.Int })
const decodeShellResult = Schema.decodeUnknownOption(ShellResult)

const commandTools = new Set(['shell.run', 'processes.start'])
const readOnlyTools = new Set(['fs.read', 'fs.glob', 'fs.grep', 'workspace.root'])
const testCommand = /\b(vitest|jest|pytest|mocha|playwright|ava|tap)\b|\b(cargo|go|deno|bun|npm|pnpm|yarn|mix|dotnet|mvn|gradle)\b[^|;&]*\btest\b|\btest:/

/** The messages one run of the agent loop posted: each carries an `agent.step` part with its run id. */
const runMessages = (threadId: string, runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel.invoke(messagesList, { thread: threadId, order: 'desc', limit: 500 })
    return page.messages
      .filter(message =>
        message.parts.some(
          part =>
            part._tag === 'Extension' && part.kind === 'agent.step' && Option.isSome(decodeStep(part.data).pipe(Option.filter(step => step.runId === runId))),
        ),
      )
      .toReversed()
  })

/** Shell commands the run ran, with their exit codes, in order. */
const commandsOf = (messages: ReadonlyArray<Message>): ReadonlyArray<CommandRun> => {
  const results = new Map<string, unknown>()
  for (const message of messages) for (const part of message.parts) if (part._tag === 'ToolResult') results.set(part.callId, part.output)
  return messages.flatMap(message =>
    message.parts.flatMap(part => {
      if (part._tag !== 'ToolCall' || !commandTools.has(part.tool)) return []
      const command = EnvelopeScopes.fields(part.input).commands[0]
      if (command === undefined) return []
      const exit = decodeShellResult(results.get(part.callId))
      return [{ command, isTest: testCommand.test(command), exitCode: Option.isSome(exit) ? exit.value.exitCode : null }]
    }),
  )
}

/** The agent's last prose of the run: what it says it did. */
const summaryOf = (messages: ReadonlyArray<Message>) =>
  messages
    .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
    .at(-1)
    ?.trim() ?? ''

/** Files the run's writing tool calls named, when no VCS diff is available. */
const touchedFiles = (messages: ReadonlyArray<Message>): ReadonlyArray<DiffFile> => {
  const paths = new Set<string>()
  for (const message of messages)
    for (const part of message.parts)
      if (part._tag === 'ToolCall' && !readOnlyTools.has(part.tool) && !commandTools.has(part.tool))
        for (const path of EnvelopeScopes.fields(part.input).paths) paths.add(path)
  return [...paths].map(path => ({ path, oldPath: null, status: 'modified', additions: 0, deletions: 0, binary: false, hunks: [] }))
}

/** The default `reviews.changes`: the JJ workspace diff when the thread has one, else the files the run's tool calls wrote. */
const defaultChanges = (input: { readonly threadId: string; readonly runId: string; readonly maxBytes: number }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const hasJj = Option.isSome(yield* Effect.option(kernel.operation(workspacesDiff.id)))
    if (hasJj) {
      const diff = yield* kernel.invoke(workspacesDiff, { thread: input.threadId, maxBytes: input.maxBytes }).pipe(
        Effect.map(Option.some),
        Effect.catchTag('WorkspaceNotFound', () => Effect.succeedNone),
      )
      if (Option.isSome(diff)) {
        // A multi-repo workspace reports one patch per repository: its files are prefixed with the repository name, which
        // is also their path under the thread workspace root, so line comments and quote checks still resolve.
        const value = diff.value
        const files =
          value.repos.length > 0
            ? value.repos.flatMap(repo =>
                parseGitPatch(repo.patch).map(file => ({
                  ...file,
                  path: `${repo.name}/${file.path}`,
                  oldPath: file.oldPath === null ? null : `${repo.name}/${file.oldPath}`,
                })),
              )
            : parseGitPatch(value.patch)
        return { source: 'jj', files, truncated: value.truncated } satisfies ChangeSet
      }
    }
    const files = touchedFiles(yield* runMessages(input.threadId, input.runId))
    return { source: files.length === 0 ? 'none' : 'tool-calls', files, truncated: false } satisfies ChangeSet
  })

/** A unified rendering of the files, for a reviewer agent's prompt. Capped at `limit` characters. */
const renderChanges = (changes: ChangeSet, limit = 60_000) => {
  const out: Array<string> = []
  for (const file of changes.files) {
    out.push(`--- ${file.oldPath ?? file.path}`, `+++ ${file.path} (${file.status})`)
    for (const hunk of file.hunks) {
      out.push(hunk.header)
      for (const line of hunk.lines) {
        const marker = line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '
        out.push(`${marker}${String(line.newLine ?? line.oldLine ?? '').padStart(5)} ${line.text}`)
      }
    }
  }
  const text = out.join('\n')
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (cut; read the files for the rest)`
}

/** What a run changed and did: its messages, commands, summary and diff (the default `reviews.changes`). */
export class RunChanges {
  static readonly messages = runMessages
  static readonly commands = commandsOf
  static readonly summary = summaryOf
  static readonly diff = defaultChanges
  static readonly render = renderChanges
}
