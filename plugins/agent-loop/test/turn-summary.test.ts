import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { createRegistry, slotItemKey } from '@maocode/docklayout'
import { type UiContribution, uiContributions } from '@maocode/docklayout/contracts'
import { PluginUi } from '@maocode/docklayout/sources'
import { Kernel } from '@maocode/kernel'
import { messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Option } from 'effect'
import { agentRun, turnsSummary, turnsTiming } from '../src/index.ts'
import { TurnFold } from '../src/turn-summary.ts'
import { scratch, session } from './harness.ts'

/**
 * The producer asks for the Effect UI body (`version: 2`, proven mounted in apps/web/test/agent-loop-cards.effect.test.ts);
 * the same module still answers the v1 Foldkit body, which is what a rollback of that declaration serves. Without the
 * declaration the loader hands the module the v1 API, as this headless test needs.
 */
const asRolledBack = (entries: ReadonlyArray<UiContribution>): ReadonlyArray<UiContribution> =>
  entries.map(entry => {
    if (entry.plugin !== 'agent-loop') return entry
    assert.deepNestedInclude(entry, { 'source.version': 2 }, `${entry.id} asks for the Effect UI body`)
    return entry.source._tag === 'Module' ? { ...entry, source: { _tag: 'Module', path: entry.source.path } } : entry
  })

const model = 'scripted/default'

describe('turn summary and tool timing', () => {
  it('folds tool calls into one line: commands and failures, files edited and read, searches', () => {
    const call = (tool: string, input: Readonly<Record<string, string>>, isError: boolean | null = false) => ({
      callId: tool,
      tool,
      step: 1,
      index: 0,
      input,
      isError,
    })
    const counts = TurnFold.countsOf([
      call('shell.run', { command: 'pnpm test' }, true),
      call('shell.run', { command: 'pnpm lint' }),
      call('fs.edit', { path: 'src/a.ts' }),
      call('fs.applyPatch', { patch: '*** Begin Patch\n*** Update File: src/b.ts\n@@\n*** Add File: src/c.ts\n*** End Patch' }),
      call('fs.read', { path: 'src/a.ts' }),
      call('fs.grep', { pattern: 'x' }),
      call('goals.get', {}),
    ])
    assert.deepStrictEqual(counts, {
      commands: 2,
      failedCommands: 1,
      edited: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
      read: ['src/a.ts'],
      searches: 1,
      otherCalls: 1,
      failedCalls: 1,
    })
    assert.strictEqual(TurnFold.lineOf(counts, 61_000), 'ran 2 commands (1 failed) · edited 3 files · read 1 file · 1 search · 1 other tool call · 1m 01s')
    assert.strictEqual(TurnFold.lineOf(TurnFold.countsOf([]), 4_000), '4s')
  })

  it.live(
    'reads each turn of a thread back from its messages and journal: the line, and when each tool call started and how long it took',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('notes.txt', 'hello\n')
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            agentLoop: { defaultModel: model, turnSummary: { model } },
            webUi: true,
            turns: [
              () => ({
                toolCalls: [
                  { name: 'fs_read', params: { path: 'notes.txt' } },
                  { name: 'fs_read', params: { path: 'missing.txt' } },
                ],
              }),
              () => ({ toolCalls: [{ name: 'shell_run', params: { command: 'echo hi' } }] }),
              () => ({ text: ['Done.'] }),
              // The summary model's answer for the finished turn.
              () => ({ text: ['Read the notes and ran echo'] }),
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'task' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read notes.txt then echo' }] })
            const run = yield* kernel.invoke(agentRun, { threadId: thread.id, wait: true })
            assert.deepInclude(run, { state: 'completed' })

            const { calls } = yield* kernel.invoke(turnsTiming, { threadId: thread.id })
            const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 })
            const callIds = page.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'ToolCall' ? [part.callId] : [])))
            assert.deepStrictEqual(
              calls.map(call => call.callId),
              callIds,
              'one timing per tool call, in order',
            )
            assert.deepStrictEqual(
              calls.map(call => [call.tool, call.step, call.isError]),
              [
                ['fs.read', 1, false],
                ['fs.read', 1, true],
                ['shell.run', 2, false],
              ],
            )
            for (const call of calls) {
              assert.isNotNull(call.startedAt)
              assert.isAtLeast(call.endedAt ?? -1, call.startedAt ?? 0)
              assert.strictEqual(call.durationMs, (call.endedAt ?? 0) - (call.startedAt ?? 0))
            }

            const { turns } = yield* kernel.invoke(turnsSummary, { threadId: thread.id })
            assert.strictEqual(turns.length, 1)
            const [turn] = turns
            assert.deepStrictEqual(
              [turn?.source, turn?.counts.commands, turn?.counts.read, turn?.counts.failedCalls],
              ['model', 1, ['notes.txt', 'missing.txt'], 1],
            )
            assert.match(turn?.line ?? '', /^Read the notes and ran echo · \d+s$/)
            const again = yield* kernel.invoke(turnsSummary, { threadId: thread.id, runId: turn?.runId ?? '' })
            assert.strictEqual(again.turns[0]?.source, 'model', 'the line is cached: the script has no answer left for a second model call')
            assert.deepStrictEqual(yield* kernel.invoke(turnsSummary, { threadId: 'no-such-thread' }), { turns: [] })

            // The two web views, loaded through the real docklayout registry as the shell loads them.
            const entries = yield* kernel.invoke(uiContributions, {})
            const registry = createRegistry()
            PluginUi.registerContributions({
              registry,
              entries: asRolledBack(entries),
              builtins: {},
              invoke: (operation, input) => kernel.invoke(operation, input),
            })
            const footer = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'timeline.turn.footer', id: 'turn-summary.footer' })))
            const footerInput = { threadId: thread.id, runId: turn?.runId ?? '' }
            const footerStart = Option.getOrThrow(footer?.init(footerInput) ?? Option.none())
            const [footerLoaded] = yield* Effect.forEach(footerStart.commands, command => command.effect)
            assert.deepNestedInclude(footerLoaded, { 'turn.line': turn?.line })
            const meta = yield* Effect.promise(() => registry.load(slotItemKey({ slot: 'timeline.tool.meta', id: 'turn-summary.tool-meta' })))
            const metaInput = { threadId: thread.id, callId: calls[2]?.callId ?? '' }
            const metaStart = Option.getOrThrow(meta?.init(metaInput) ?? Option.none())
            const [metaLoaded] = yield* Effect.forEach(metaStart.commands, command => command.effect)
            assert.deepNestedInclude(metaLoaded, { 'timing.durationMs': calls[2]?.durationMs })
            const settledMeta = Option.getOrThrow(meta?.update(metaStart.state, metaLoaded, metaInput) ?? Option.none())
            assert.lengthOf(settledMeta.commands, 0, 'a finished call is not read again')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the local runtime profile and runs four scripted model calls.
    10_000,
  )
})
