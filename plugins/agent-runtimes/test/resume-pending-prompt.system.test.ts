import { assert, describe } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { messagesSend } from '@notrecode/threads/contracts'
import { Effect, FileSystem } from 'effect'
import { agentExternalAccountFailed } from '@notrecode/agent-runtime-contracts/accounts'
import { accountIn, detailOf, live, messagesOf, sessionMarkers, spawns, textOf, threadWith, withSession, type Scratch } from './harness.ts'

/**
 * A turn that ends on its CLI's report alone — the provider gateway answered 502, so Vibe exits with an
 * `infrastructure_failure` report that names a session — posts a session marker and no answer. That marker is how a later
 * turn resumes the CLI's session; it is not the agent answering the thread, so the prompt the failed turn never answered
 * stays pending, and the next authorized turn sends it again on the same session, in the same workspace.
 *
 * The fake Vibe CLI is the real one for this path: a profile named `/exhausted` makes it write the report-only failure and
 * exit, the shape `vibe-gateway.test.ts` pins for a transient gateway answer. Nothing is simulated: the kernel, the runs
 * engine, SQLite and one child process per turn are the real ones.
 */
const refusals = () =>
  definePlugin({
    id: 'test-vibe-account-refusals',
    version: '1.0.0',
    operations: [agentExternalAccountFailed],
    setup: Effect.succeed([
      contribute(agentExternalAccountFailed).impl({
        name: 'vibe-account-refusals',
        strength: 'normal',
        run: () => Effect.succeed({ retry: false }),
      }),
    ]),
  })

/**
 * One account whose provider answers again after its report-only refusal: the same account name and the same CLI profile
 * directory, so the session the failed turn recorded is still the resumable one. Only the fake CLI's failure trigger
 * moves — it refuses while its `VIBE_HOME` ends in `/exhausted` — which is what a gateway recovering looks like from the
 * runtime's side. The account, its directory and its session never change.
 */
const recoveringAccount = (dirs: Scratch) => {
  let refused = true
  return accountIn({
    runtime: 'vibe',
    account: 'vibe-mine',
    profileDir: `${dirs.home}/vibe-mine`,
    environment: () => {
      const profile = refused ? `${dirs.home}/exhausted` : `${dirs.home}/vibe-mine`
      refused = false
      return { VIBE_HOME: profile, MISTRAL_API_KEY: 'synthetic-key', VIBE_CLI_OIDC_ENABLED: '0' }
    },
  })
}

const countOf = (text: string, needle: string) => text.split(needle).length - 1

const agentTextOf = (
  messages: ReadonlyArray<{ readonly author: { readonly kind: string }; readonly parts: ReadonlyArray<{ readonly _tag: string; readonly text?: string }> }>,
) =>
  messages
    .filter(message => message.author.kind === 'agent')
    .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' && part.text !== undefined ? [part.text] : [])))

describe.concurrent('a report-only failure leaves the prompt pending', () => {
  live(
    'a session receipt does not answer a prompt: the next authorized turn resends the original message on the recorded session',
    () =>
      withSession(
        'vibe',
        dirs =>
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const fs = yield* FileSystem.FileSystem
            const threadId = yield* threadWith('first')

            const failed = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.strictEqual(failed.state, 'failed', 'the gateway refusal fails the turn')
            assert.include((yield* detailOf(failed.runId)).reason ?? '', 'You have reached your usage limit.')
            const afterFailure = yield* messagesOf(threadId)
            // The failed turn wrote the session its report named, and no answer at all.
            assert.deepStrictEqual(sessionMarkers(afterFailure), ['vibe-sess-1'])
            assert.deepStrictEqual(agentTextOf(afterFailure), [], 'a report-only failure posts no answer')
            assert.strictEqual((yield* detailOf(failed.runId)).state, 'failed')

            const second = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
            assert.isTrue(second.started, 'the prompt the failed turn never answered is still pending')
            assert.notStrictEqual(second.runId, failed.runId)
            assert.strictEqual(second.state, 'completed', (yield* detailOf(second.runId)).reason ?? '')

            const text = textOf(yield* messagesOf(threadId))
            // One original user message, sent once more: on the session the failed turn recorded, with no model re-asked.
            assert.strictEqual(countOf(text, 'prompt:first resume:vibe-sess-1 model:none'), 1)
            assert.include(text, 'done', 'the CLI answered the second time')
            // The same workspace the failed turn ran in.
            assert.include(text, `cwd:${yield* fs.realPath(dirs.workspace)}`)
            assert.include(text, `pwd:${dirs.workspace}`)
            // The marker is written once: the resumed session is the same one, so the retry posts no second receipt.
            assert.deepStrictEqual(sessionMarkers(yield* messagesOf(threadId)), ['vibe-sess-1'])

            // A real answer consumes the input: the marker the failed turn left never counts as one.
            const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true }))
            assert.strictEqual(empty._tag, 'NothingToRun')
          }),
        { account: dirs => [recoveringAccount(dirs), refusals()] },
      ),
    spawns(2),
  )

  live(
    'a prior actual response still consumes input',
    () =>
      withSession('vibe', () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* threadWith('first')
          const answered = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
          assert.strictEqual(answered.state, 'completed')
          assert.include(textOf(yield* messagesOf(threadId)), 'prompt:first resume:none')
          const empty = yield* Effect.flip(kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true }))
          assert.strictEqual(empty._tag, 'NothingToRun')
          // New input is what a turn answers, not the answer that came before it.
          yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'second' }] })
          const again = yield* kernel.invoke(agentRun, { threadId, agent: 'vibe', wait: true })
          assert.isTrue(again.started)
          assert.include(textOf(yield* messagesOf(threadId)), 'prompt:second resume:vibe-sess-1 model:none')
        }),
      ),
    spawns(2),
  )
})
