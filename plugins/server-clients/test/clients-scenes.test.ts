import { assert, describe, it } from '@effect/vitest'
import { serverClients, serverHistory } from '@notrecode/server-clients'
import { Option, Schema } from 'effect'
import scenes from '../ui/scenes.ts'

/**
 * The Clients panel's scenes: the declared states, and every fixture answer decoding through the real operation's output
 * Schema, so a scene that drifted from `server.clients` or `server.history` fails here instead of drawing a shape no
 * server sends.
 */

const decodesClients = Schema.decodeUnknownOption(serverClients.output)
const decodesHistory = Schema.decodeUnknownOption(serverHistory.output)

describe('the Clients panel scenes', () => {
  it('declares the four states plus a phone viewport', () => {
    assert.deepStrictEqual(
      scenes.scenes.map(each => `${each.id} ${each.state} ${each.viewport}`),
      [
        'server-clients-empty empty desktop',
        'server-clients-loading loading desktop',
        'server-clients-error error desktop',
        'server-clients-populated populated desktop',
        'server-clients-phone phone phone',
      ],
    )
  })

  it('every successful fixture is an answer the operation could send, with a browser login to revoke', () => {
    for (const scene of scenes.scenes)
      for (const fixture of scene.fixtures) {
        assert.include([serverClients.id, serverHistory.id], fixture.operation, `${scene.id} only answers server-clients reads`)
        if (!fixture.reply.ok) continue
        const decodes =
          fixture.operation === serverClients.id ? Option.isSome(decodesClients(fixture.reply.output)) : Option.isSome(decodesHistory(fixture.reply.output))
        assert.isTrue(decodes, `${scene.id}: ${fixture.operation} decodes`)
      }
    const populated = scenes.scenes.find(each => each.id === 'server-clients-populated')
    const answer = populated?.fixtures.find(each => each.operation === serverClients.id)?.reply
    const decoded = answer?.ok === true ? decodesClients(answer.output) : Option.none()
    assert.isTrue(Option.isSome(decoded))
    if (Option.isSome(decoded))
      assert.deepStrictEqual(
        decoded.value.clients.map(each => each.login),
        ['web-mac', 'web-iphone', null],
      )
  })
})
