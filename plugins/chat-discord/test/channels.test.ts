import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fakeDiscord } from './fake-rest.ts'

const view = 1n << 10n
const send = 1n << 11n
const admin = 1n << 3n
const bits = (...flags: ReadonlyArray<bigint>) => String(flags.reduce((all, flag) => all | flag, 0n))

/**
 * The channels the picker offers: every text or announcement channel, in every server the bot is in, where its roles and
 * the channel's overwrites leave it View Channel and Send Messages.
 */
describe('discord channels the bot can post in', () => {
  it.live('computes the bot’s permissions per channel from roles and overwrites, and keeps the ones it can view and send in', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { rest, calls } = yield* fakeDiscord([
          { status: 200, body: { id: 'bot-1', username: 'notrebot' } },
          {
            status: 200,
            body: [
              { id: 'g-1', name: 'Notrecode' },
              { id: 'g-2', name: 'Admin server' },
            ],
          },
          // Server 1: @everyone views and sends; a role the bot lacks is irrelevant.
          {
            status: 200,
            body: {
              id: 'g-1',
              owner_id: 'person-1',
              roles: [
                { id: 'g-1', permissions: bits(view, send) },
                { id: 'role-bot', permissions: '0' },
              ],
            },
          },
          { status: 200, body: { roles: ['role-bot'] } },
          {
            status: 200,
            body: [
              { id: 'c-general', type: 0, name: 'general', position: 1, permission_overwrites: [] },
              { id: 'c-voice', type: 2, name: 'Voice', position: 0, permission_overwrites: [] },
              // @everyone denied View, the bot's role allowed it back.
              {
                id: 'c-links',
                type: 0,
                name: 'links',
                position: 3,
                permission_overwrites: [
                  { id: 'g-1', type: 0, allow: '0', deny: bits(view) },
                  { id: 'role-bot', type: 0, allow: bits(view), deny: '0' },
                ],
              },
              // The bot itself denied Send.
              {
                id: 'c-readonly',
                type: 5,
                name: 'announcements',
                position: 2,
                permission_overwrites: [{ id: 'bot-1', type: 1, allow: '0', deny: bits(send) }],
              },
              // @everyone denied View, nothing gives it back.
              { id: 'c-private', type: 0, name: 'private', position: 4, permission_overwrites: [{ id: 'g-1', type: 0, allow: '0', deny: bits(view) }] },
            ],
          },
          // Server 2: an administrator role sees through every overwrite.
          {
            status: 200,
            body: {
              id: 'g-2',
              owner_id: 'person-2',
              roles: [
                { id: 'g-2', permissions: '0' },
                { id: 'role-admin', permissions: bits(admin) },
              ],
            },
          },
          { status: 200, body: { roles: ['role-admin'] } },
          {
            status: 200,
            body: [{ id: 'c-hidden', type: 0, name: 'ops', position: 0, permission_overwrites: [{ id: 'g-2', type: 0, allow: '0', deny: bits(view, send) }] }],
          },
        ])
        const channels = yield* rest.channels
        assert.deepStrictEqual(channels, [
          { channel: 'c-hidden', name: 'ops', guild: 'g-2', guildName: 'Admin server' },
          { channel: 'c-general', name: 'general', guild: 'g-1', guildName: 'Notrecode' },
          { channel: 'c-links', name: 'links', guild: 'g-1', guildName: 'Notrecode' },
        ])
        assert.deepStrictEqual(
          calls.map(call => call.path),
          [
            '/users/@me',
            '/users/@me/guilds',
            '/guilds/g-1',
            '/guilds/g-1/members/bot-1',
            '/guilds/g-1/channels',
            '/guilds/g-2',
            '/guilds/g-2/members/bot-1',
            '/guilds/g-2/channels',
          ],
        )
      }),
    ),
  )
})
