import { assert, describe } from '@effect/vitest'
import { claudeCodeProtocolId } from '@notrecode/agent-runtime-contracts/ids'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { approvalsPlugin } from '@notrecode/tools-core'
import { type ApprovalMode, approvalsSetMode } from '@notrecode/tools-core/contracts'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { claudeCodeProtocol } from '../src/index.ts'
import { live, messagesOf, scratch, type Scratch, session, spawns, textOf, withSession } from './harness.ts'

const alice: Invocation = { participant: { id: 'human:alice', kind: 'human' }, scope: {}, correlationId: 'corr-alice' }

interface Modes {
  readonly installation: ApprovalMode
  readonly project: ApprovalMode
  /** Set by a person for the thread itself. */
  readonly thread?: ApprovalMode
  /** Set by a person for the thread this one was started from. */
  readonly parent?: ApprovalMode
}

const approvals = (modes: Modes, dirs: Scratch) => approvalsPlugin({ defaultMode: modes.installation, projects: { [dirs.workspace]: modes.project } })

/** What the CLI answered in one turn of a thread of the workspace project. */
const answerOf = (input: { readonly agent: string; readonly modes: Modes; readonly dirs: Scratch }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const above = input.modes.parent === undefined ? undefined : yield* kernel.invoke(threadsCreate, { title: 'above', project: input.dirs.workspace })
    if (above !== undefined && input.modes.parent !== undefined)
      yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: above.id, mode: input.modes.parent }).pipe(withInvocation(alice))
    const thread = yield* kernel.invoke(threadsCreate, {
      title: 'of a project',
      project: input.dirs.workspace,
      ...(above === undefined ? {} : { parent: above.id }),
    })
    if (input.modes.thread !== undefined)
      yield* kernel.invoke(approvalsSetMode, { level: 'thread', id: thread.id, mode: input.modes.thread }).pipe(withInvocation(alice))
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'read the readme' }] })
    const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: input.agent, wait: true })
    assert.strictEqual(started.state, 'completed')

    return textOf(yield* messagesOf(thread.id))
  })

const antigravity = (modes: Modes, skips: boolean) =>
  withSession('antigravity', dirs => Effect.map(answerOf({ agent: 'antigravity', modes, dirs }), text => assert.include(text, `skips:${skips}`)), {
    account: dirs => [approvals(modes, dirs)],
  })

const claude = (modes: Modes, bypasses: boolean) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const definition = {
      id: 'claude-code',
      description: 'Claude Code, answering with the arguments it was started with.',
      protocol: claudeCodeProtocolId,
      binary: process.execPath,
      args: [dirs.fakeCli, '--fake-echo-argv'],
    }
    yield* session(
      { ...dirs, mode: 'protocols', providers: [{ definition, protocols: [claudeCodeProtocol] }], plugins: [approvals(modes, dirs)] },
      Effect.map(answerOf({ agent: 'claude-code', modes, dirs }), text => {
        assert.include(text, '--permission-mode', 'the CLI answers with its arguments')
        assert.strictEqual(text.includes('bypassPermissions'), bypasses, text)
      }),
    )
  })

describe.concurrent.each([
  { cli: 'Antigravity', turn: antigravity },
  { cli: 'Claude Code', turn: claude },
])('the approval mode of a project in a $cli turn', ({ turn }) => {
  live('asks when the project asks, whatever the installation allows', () => turn({ installation: 'full-access', project: 'ask' }, false), spawns(1))

  live('asks when the installation asks, whatever the project allows', () => turn({ installation: 'ask', project: 'full-access' }, false), spawns(1))

  live('runs unasked when both allow it', () => turn({ installation: 'full-access', project: 'full-access' }, true), spawns(1))

  live("follows the thread's own mode above both", () => turn({ installation: 'ask', project: 'ask', thread: 'full-access' }, true), spawns(1))

  live('asks when the thread it was started from asks', () => turn({ installation: 'full-access', project: 'full-access', parent: 'ask' }, false), spawns(1))

  live(
    'asks when the installation asks, whatever the thread it was started from allows',
    () => turn({ installation: 'ask', project: 'full-access', parent: 'auto-edit' }, false),
    spawns(1),
  )
})
