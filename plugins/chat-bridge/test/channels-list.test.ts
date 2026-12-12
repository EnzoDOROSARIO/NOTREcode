import { assert, describe, it } from '@effect/vitest'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsList, runsWatch } from '@notrecode/runs/contracts'
import { Effect, Stream } from 'effect'
import {
  chatBridgeBindings,
  chatBridgeChannelsAdd,
  chatBridgeChannelsAvailable,
  chatBridgeChannelsList,
  chatBridgeChannelsRemove,
  chatBridgeChannelsSet,
  chatBridgeRoute,
} from '../src/index.ts'
import { serving, session } from './harness.ts'

const script = (request: ModelRequest) => ({ text: [`system=${request.system ?? ''}`] })
const options = { script, agents: [{ id: 'scout', systemPrompt: 'You are the scout.' }] }
const owner = 'discord-owner'
const timeout = 20_000

const summary = (channels: ReadonlyArray<{ readonly channel: string; readonly profile: string | null; readonly mode: string; readonly configured: boolean }>) =>
  channels.map(each => `${each.channel} ${each.profile ?? '-'} ${each.mode}${each.configured ? ' configured' : ''}`)

describe('the channels the bridge listens in', () => {
  it.live(
    'adds channels the bot can see, several at once, refuses others with the repair, and removes them only with confirm',
    () =>
      session(options, ({ kernel, chat }) =>
        Effect.gen(function* () {
          yield* serving(kernel)
          assert.deepStrictEqual(summary((yield* kernel.invoke(chatBridgeChannelsList, {})).channels), ['channel-1 - threads configured'])
          const offered = (yield* kernel.invoke(chatBridgeChannelsAvailable, {})).channels
          assert.deepStrictEqual(
            offered.map(each => `${each.guildName}/${each.name}${each.added ? ' added' : ''}`),
            ['Notrecode/notrebot added', 'Notrecode/links', 'Friends/general'],
          )

          const refused = yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2', 'channel-x'] }).pipe(Effect.flip)
          assert.strictEqual(refused._tag, 'ChatBridgeRefused')
          assert.include(refused.message, 'channel-x')
          assert.include('hint' in refused ? refused.hint : '', 'View Channel')
          assert.deepStrictEqual(
            summary((yield* kernel.invoke(chatBridgeChannelsList, {})).channels),
            ['channel-1 - threads configured'],
            'nothing is half added',
          )

          const added = yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2', 'channel-9'], profile: 'scout' })
          assert.strictEqual(added.added, 2)
          assert.deepStrictEqual(summary(added.channels), ['channel-1 - threads configured', 'channel-2 scout threads', 'channel-9 scout threads'])
          assert.include(chat.listenedGuilds(), 'guild-9', 'a new server is listened to at once')
          assert.strictEqual((yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2'] })).added, 0, 'adding again changes nothing')

          const badProfile = yield* kernel.invoke(chatBridgeChannelsSet, { channel: 'channel-2', profile: 'nobody' }).pipe(Effect.flip)
          assert.include('hint' in badProfile ? badProfile.hint : '', 'scout')

          const preview = yield* kernel.invoke(chatBridgeChannelsRemove, { channels: ['channel-9'] })
          assert.isFalse(preview.removed)
          assert.deepStrictEqual(
            preview.channels.map(each => each.channel),
            ['channel-9'],
          )
          assert.lengthOf((yield* kernel.invoke(chatBridgeChannelsList, {})).channels, 3, 'a preview changes nothing')
          assert.isTrue((yield* kernel.invoke(chatBridgeChannelsRemove, { channels: ['channel-9'], confirm: true })).removed)
          assert.deepStrictEqual(summary((yield* kernel.invoke(chatBridgeChannelsList, {})).channels), [
            'channel-1 - threads configured',
            'channel-2 scout threads',
          ])
          const configured = yield* kernel.invoke(chatBridgeChannelsRemove, { channels: ['channel-1'], confirm: true }).pipe(Effect.flip)
          assert.include('hint' in configured ? configured.hint : '', 'chat-bridge.discordChannel')
        }),
      ),
    timeout,
  )

  it.live(
    'a post in an added channel opens a mirror whose turns run on that channel’s profile until /profile picks another',
    () =>
      session(options, ({ kernel, chat }) =>
        Effect.gen(function* () {
          yield* serving(kernel)
          yield* kernel.invoke(chatBridgeChannelsAdd, { channels: ['channel-2'] })
          yield* kernel.invoke(chatBridgeChannelsSet, { channel: 'channel-2', profile: 'scout' })
          yield* chat.say({ id: 'post-1', place: 'channel-2', guild: 'guild-1', authorId: owner, authorName: 'owner', text: 'What about this?' })
          yield* chat.nextPost
          assert.include((yield* chat.nextPost).text, 'system=You are the scout.')
          const binding = (yield* kernel.invoke(chatBridgeBindings, {})).bindings[0]
          assert.strictEqual(binding?.channel, 'channel-2')
          const first = (yield* kernel.invoke(runsList, { threadId: binding?.thread ?? '', kind: 'agent.turn' }))[0]
          yield* kernel.stream(runsWatch, { runId: first?.runId ?? '' }).pipe(
            Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === 'completed'),
            Stream.runHead,
            Effect.timeout('4 seconds'),
          )
          yield* kernel.invoke(chatBridgeRoute, { thread: binding?.thread ?? '', agent: 'default' })
          yield* chat.say({ id: 'reply-1', place: binding?.place ?? '', guild: 'guild-1', authorId: owner, authorName: 'owner', text: 'And now?' })
          const next = yield* chat.nextPost
          assert.include(next.text, 'system=You are agent default.', 'a binding’s own profile wins')
        }),
      ),
    timeout,
  )
})
