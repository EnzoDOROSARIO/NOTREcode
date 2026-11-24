import { assert, describe, it } from '@effect/vitest'
import { agentMailPlugin, agentsMail, agentsMailWatch, agentsSend, Mail } from '@maocode/agent-mail'
import { membersPlugin, orgsCreate } from '@maocode/members'
import { builtin } from '@maocode/runtime'
import { withInvocation } from '@maocode/kernel'
import { messagesList, threadsCreate } from '@maocode/threads/contracts'
import { Effect, Fiber, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { agentsShare, peersCall, peersDiscover } from '../src/contracts.ts'
import { nodeFederationLayer } from '../src/platform.ts'
import { startAgentInstallation } from './agent-installation.ts'
import { as, startInstallation } from './harness.ts'

const NoConfig = Schema.Struct({})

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

  it.live(
    'a peer messages an agent shared with it through peers.call agents.send; once B turns membership on, the same send is refused for a non-member',
    () =>
      Effect.gen(function* () {
        const members = builtin({ id: 'members-fixture', description: 'Membership.', enabledByDefault: true, config: NoConfig, plugins: () => [membersPlugin] })
        const b = yield* startAgentInstallation({ name: 'b', turns: [{ text: ['noted on B'] }], builtins: [members] })
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'mao-agent-mail-a-' })
        const a = yield* startInstallation({ databasePath: path.join(directory, 'a.sqlite') })
        const alice = yield* a.participant('alice')
        const shared = yield* b.kernel.invoke(agentsShare, { agent: 'default', with: alice.id, scope: 'invoke' })
        yield* a.kernel.invoke(peersDiscover, { url: b.url, accept: true }).pipe(as(alice))

        const send = (body: string) =>
          a.kernel.invoke(peersCall, { resource: shared.resource, operation: 'agents.send', input: { to: shared.resource, body } }).pipe(as(alice))
        const reading = yield* Effect.forkChild(
          b.kernel.stream(agentsMailWatch, {}).pipe(
            Stream.filter(mail => mail.state === 'read'),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          ),
          { startImmediately: true },
        )
        const sent = Schema.decodeUnknownSync(Mail)(yield* send('Please look at the flaky test.'))
        assert.deepInclude(sent, { toKind: 'agent', to: 'agent:default', agent: 'default', state: 'delivered' })
        assert.strictEqual(sent.from.id, alice.id)
        const read = yield* Fiber.join(reading)
        assert.strictEqual(read.id, sent.id)
        assert.isNotNull(read.runId, "B's agent turn read the peer's message")

        // Membership on: alice's did is no member of B's organization, so the delivery's thread and turn are refused.
        yield* b.kernel.invoke(orgsCreate, { id: 'team' })
        const refused = yield* Effect.flip(send('Again, please.'))
        assert.include(JSON.stringify(refused), 'MailRefused')
        assert.include(JSON.stringify(refused), 'notAllowed')
      }).pipe(Effect.scoped, Effect.provide(nodeFederationLayer)),
    // Two installations and one agent turn on B.
    20_000,
  )
})
