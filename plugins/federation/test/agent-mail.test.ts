import { assert, describe, it } from '@effect/vitest'
import { agentMailPlugin, agentsMail, agentsMailWatch, agentsSend } from '@maocode/agent-mail'
import { withInvocation } from '@maocode/kernel'
import { messagesList, threadsCreate } from '@maocode/threads/contracts'
import { Effect, FileSystem, Option, Path, Stream } from 'effect'
import { agentsShare, peersDiscover } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { startAgentInstallation } from './agent-installation.ts'
import { as, startInstallation } from './harness.ts'

describe('agent mail across installations', () => {
  it.live(
    "a message to a peer's shared agent: its loop runs on B over A's mailbox thread, the mail is read, and B's answer comes back as a reply",
    () =>
      Effect.gen(function* () {
        const b = yield* startAgentInstallation({ name: 'b', turns: [{ text: ['4, from B'] }] })
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-agent-mail-a-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite'), plugins: [agentMailPlugin()] })
        const alice = yield* a.participant('alice')
        const shared = yield* b.kernel.invoke(agentsShare, { agent: 'default', with: alice.id, scope: 'invoke' })
        yield* a.kernel.invoke(peersDiscover, { url: b.url, accept: true }).pipe(as(alice))
        const thread = yield* a.kernel.invoke(threadsCreate, { title: 'ask B' }).pipe(as(alice))

        const sent = yield* a.kernel
          .invoke(agentsSend, { to: shared.resource, body: 'What is 2+2?' })
          .pipe(withInvocation({ participant: alice, scope: { thread: thread.id }, correlationId: 'ask-b' }))
        assert.deepInclude(sent, { toKind: 'remote', to: shared.resource, state: 'delivered' })

        const answered = yield* a.kernel.stream(agentsMailWatch, { id: sent.id }).pipe(
          Stream.filter(mail => mail.state === 'answered'),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          as(alice),
        )
        assert.isNotNull(answered.readAt, 'the remote turn read it')
        const reply = yield* a.kernel.invoke(agentsMail, { id: answered.answerId ?? '' }).pipe(as(alice))
        assert.deepInclude(reply, {
          from: { id: shared.resource, kind: 'agent' },
          to: `thread:${thread.id}`,
          body: '4, from B',
          replyTo: sent.id,
          depth: 2,
          state: 'delivered',
        })

        const mailbox = yield* a.kernel.invoke(messagesList, { thread: sent.thread ?? '' }).pipe(as(alice))
        assert.deepStrictEqual(
          mailbox.messages.map(message => (message.author.id === shared.agentDid ? 'agent' : message.author.kind)),
          ['automation', 'agent'],
          "the question and B's answer, both in A's mailbox thread",
        )
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Two installations (runtime boot, loopback federation server) and one remote agent turn.
    20_000,
  )
})
