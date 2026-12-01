import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@maocode/agent-loop'
import { Kernel, type Plugin } from '@maocode/kernel'
import type { RuntimeServices } from '@maocode/runtime'
import { Effect } from 'effect'
import { codexProtocol, codexProtocolId } from '../src/index.ts'
import { type Scratch, accountIn, live, messagesOf, scratch, session, spawns, textOf, threadWith } from './harness.ts'

/**
 * C8: what a `codex` turn is started with. `codex exec` refuses a workspace that is no git repository unless the run says
 * `--skip-git-repo-check`, so the flag is part of the protocol and not of the machine; and nothing but the account
 * profile selects `CODEX_HOME`, so a turn never silently reads the config home of whoever runs the harness.
 */

/** The CODEX_HOME the fake CLI ran under, as it echoes it at the end of its answer. */
const codexHomeIn = (text: string) => {
  const start = text.indexOf('codexHome:')
  assert.isAbove(start, -1, `the fake CLI did not echo its CODEX_HOME: ${text}`)
  const from = start + 'codexHome:'.length
  const end = text.indexOf('\n', from)
  return text.slice(from, end < 0 ? undefined : end)
}

/** The runtime under test, through the plugin a distribution ships: agent `codex`, the codex protocol, and the echo. */
const codexProvider = (fakeCli: string) => ({
  definition: {
    id: 'codex',
    description: 'OpenAI Codex through `codex exec --json`, with the flags this protocol sets.',
    protocol: codexProtocolId,
    binary: process.execPath,
    args: [fakeCli, '--fake-codex', '--fake-echo-argv'],
  },
  protocols: [codexProtocol],
})

/** One codex turn in a scratch installation, on `plugins` beside the runtime; answers the thread's text. */
const codexTurn = (dirs: Scratch, plugins: ReadonlyArray<Plugin<RuntimeServices>> = []) =>
  session(
    { ...dirs, mode: 'protocols', providers: [codexProvider(dirs.fakeCli)], plugins },
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const threadId = yield* threadWith('ping')
      const run = yield* kernel.invoke(agentRun, { threadId, agent: 'codex', wait: true })
      assert.strictEqual(run.state, 'completed')
      return textOf(yield* messagesOf(threadId))
    }),
  )

describe('the codex protocol argv', () => {
  it('asks for the JSON stream, skips the git-repo check and names the sandbox before the prompt', () => {
    assert.deepStrictEqual(codexProtocol.args({ prompt: 'ping', sessionId: null, fullAccess: false }), [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'workspace-write',
      'ping',
    ])
  })

  it('names the model the thread selected, before `resume` and the prompt', () => {
    assert.deepStrictEqual(codexProtocol.args({ prompt: 'ping', sessionId: null, fullAccess: false, model: 'gpt-5-codex' }), [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'workspace-write',
      '--model',
      'gpt-5-codex',
      'ping',
    ])
    assert.notInclude(codexProtocol.args({ prompt: 'ping', sessionId: null, fullAccess: false }), '--model', 'no model selected adds no flag')
  })

  it('resumes a stored thread between the flags and the prompt', () => {
    assert.deepStrictEqual(codexProtocol.args({ prompt: 'ping', sessionId: 'thr-1', fullAccess: false }), [
      'exec',
      '--json',
      '--skip-git-repo-check',
      '--sandbox',
      'workspace-write',
      'resume',
      'thr-1',
      'ping',
    ])
  })
})

describe.concurrent('a codex turn on the CLI', () => {
  live(
    'runs `codex exec --json --skip-git-repo-check` and takes its config home from the account profile alone',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const profileDir = `${dirs.home}/profiles/codex-work`
        const text = yield* codexTurn(dirs, [
          accountIn({ runtime: 'codex', account: 'codex-work', profileDir, environment: profile => ({ CODEX_HOME: profile }) }),
        ])
        // The protocol's own flags follow the fake CLI's own: `exec`, the JSON stream, the flag that makes a workspace
        // without a repository usable, the sandbox, and the prompt last.
        assert.include(text, 'argv:[--fake-codex --fake-echo-argv exec --json --skip-git-repo-check --sandbox workspace-write ping]')
        assert.strictEqual(codexHomeIn(text), profileDir, 'the account profile is the CLI config home, nothing else')
      }),
    spawns(1),
  )

  live(
    'adds no CODEX_HOME of its own: with no account profile the CLI keeps the environment it was started in',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const text = yield* codexTurn(dirs)
        // Nothing registered `agent.external.account`, so the profile is empty and the CLI inherits this process's: a
        // runtime that picked a home for the user would break the login the user already made.
        assert.strictEqual(codexHomeIn(text), process.env.CODEX_HOME ?? 'unset')
      }),
    spawns(1),
  )
})
