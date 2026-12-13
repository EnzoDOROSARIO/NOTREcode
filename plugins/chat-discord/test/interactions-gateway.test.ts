import { assert, describe, it } from '@effect/vitest'
import type { ChatCommand, ChatPress } from '@notrecode/chat-bridge/contracts'
import { Effect, Queue, Redacted, Schema } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { discordAdapter } from '../src/adapter.ts'
import { fakeGateway } from './fake-gateway.ts'
import { fakeChannel, fakeDiscord, testInstance } from './fake-rest.ts'

/** A Discord application command or autocomplete interaction as the Gateway dispatches it. */
const interaction = (input: { readonly type: 2 | 4; readonly name: string; readonly value: string; readonly user?: string }) => ({
  id: `i-${input.name}`,
  token: 'interaction-token',
  type: input.type,
  application_id: 'app-1',
  guild_id: 'guild-1',
  channel_id: 'thread-1',
  member: { user: { id: input.user ?? 'discord-owner', username: 'owner' } },
  data: { name: input.name, type: 1, options: [{ name: input.name, type: 3, value: input.value, focused: input.type === 4 }] },
})

const connected = Effect.gen(function* () {
  const gateway = yield* fakeGateway
  const discord = yield* fakeDiscord([], fakeChannel())
  const adapter = yield* discordAdapter({
    token: Redacted.make('test-bot-token'),
    guildId: 'guild-1',
    channelId: 'channel-1',
    instance: testInstance(),
    socket: gateway.socket,
    baseUrl: discord.baseUrl,
  }).pipe(Effect.provide(FetchHttpClient.layer))
  const commands = yield* Queue.unbounded<ChatCommand>()
  const presses = yield* Queue.unbounded<ChatPress>()
  yield* adapter.listen({
    guilds: [],
    places: Effect.succeed([]),
    ready: () => Effect.void,
    message: () => Effect.void,
    command: command =>
      Effect.as(
        Queue.offer(commands, command),
        command.kind === 'suggest'
          ? { _tag: 'Choices', choices: ['scripted/fast', 'scripted/default'] }
          : { _tag: 'Reply', text: 'Next turns here use scripted/fast.' },
      ),
    press: press => Effect.as(Queue.offer(presses, press), { _tag: 'Update', text: '✅ Approved by <@discord-owner>' }),
  })
  yield* gateway.hello(60_000)
  yield* gateway.next
  yield* gateway.dispatch({ t: 'READY', s: 1, d: { user: { id: 'bot-1', username: 'notrebot' }, application: { id: 'app-1' } } })

  return { gateway, discord, commands, presses }
})

describe('discord slash commands over the Gateway', () => {
  it.live('registers /model, /effort and /profile on the server once Discord says ready, each with typed suggestions', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { discord } = yield* connected
        const call = yield* discord.nextCall
        assert.strictEqual(call.method, 'PUT')
        assert.strictEqual(call.path, '/applications/app-1/guilds/guild-1/commands')
        const commands = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({ name: Schema.String })))(call.body)
        assert.deepStrictEqual(
          commands.map(command => command.name),
          ['model', 'effort', 'profile'],
        )
        assert.include(JSON.stringify(call.body), '"autocomplete":true')
      }),
    ),
  )

  it.live('hands a command to the bridge and answers it privately through the interaction callback', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { gateway, discord, commands } = yield* connected
        yield* discord.nextCall
        yield* gateway.dispatch({ t: 'INTERACTION_CREATE', s: 2, d: interaction({ type: 2, name: 'model', value: 'scripted/fast' }) })
        const command = yield* Queue.take(commands).pipe(Effect.timeout('4 seconds'))
        assert.deepStrictEqual(command, { id: 'i-model', kind: 'run', name: 'model', value: 'scripted/fast', place: 'thread-1', authorId: 'discord-owner' })
        const reply = yield* discord.nextCall
        assert.strictEqual(reply.path, '/interactions/i-model/interaction-token/callback')
        assert.deepStrictEqual(reply.body, { type: 4, data: { content: 'Next turns here use scripted/fast.', flags: 64, allowed_mentions: { parse: [] } } })
      }),
    ),
  )

  it.live('hands a button press to the bridge and rewrites the pressed message without its buttons', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { gateway, discord, presses } = yield* connected
        yield* discord.nextCall
        yield* gateway.dispatch({
          t: 'INTERACTION_CREATE',
          s: 2,
          d: {
            id: 'i-press',
            token: 'interaction-token',
            type: 3,
            guild_id: 'guild-1',
            channel_id: 'thread-1',
            member: { user: { id: 'discord-owner' } },
            data: { custom_id: 'notre:run:run-1:approve', component_type: 2 },
          },
        })
        const press = yield* Queue.take(presses).pipe(Effect.timeout('4 seconds'))
        assert.deepStrictEqual(press, { id: 'i-press', button: 'notre:run:run-1:approve', place: 'thread-1', authorId: 'discord-owner' })
        const reply = yield* discord.nextCall
        assert.strictEqual(reply.path, '/interactions/i-press/interaction-token/callback')
        assert.deepStrictEqual(reply.body, {
          type: 7,
          data: { content: '✅ Approved by <@discord-owner>', components: [], allowed_mentions: { parse: [] } },
        })
      }),
    ),
  )

  it.live('answers autocomplete with the choices the bridge suggests', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { gateway, discord, commands } = yield* connected
        yield* discord.nextCall
        yield* gateway.dispatch({ t: 'INTERACTION_CREATE', s: 2, d: interaction({ type: 4, name: 'model', value: 'fa' }) })
        const command = yield* Queue.take(commands).pipe(Effect.timeout('4 seconds'))
        assert.strictEqual(command.kind, 'suggest')
        const reply = yield* discord.nextCall
        assert.deepStrictEqual(reply.body, {
          type: 8,
          data: {
            choices: [
              { name: 'scripted/fast', value: 'scripted/fast' },
              { name: 'scripted/default', value: 'scripted/default' },
            ],
          },
        })
      }),
    ),
  )
})
