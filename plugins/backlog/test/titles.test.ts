import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ScriptedTurn } from '@notrecode/models'
import type { ModelRequest } from '@notrecode/models/contracts'
import { Effect, type Scope } from 'effect'
import { backlogCapture, backlogGet, backlogSuggestTitle, backlogTitling } from '../src/contracts.ts'
import { scratch, session, untilItem } from './harness.ts'

/**
 * Generated item titles (thread-titles' mechanism on the backlog): off until `titleRoutes` names a model; with one, a
 * capture worth retitling (a description, or a first line too long to scan) gets a short title and keeps its first line
 * at the top of the description.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 30_000)

const longFirstLine = 'the board header still says Kanban after the rename and nobody can find the backlog page anymore'

describe('generated titles', () => {
  live('with a title route, a long capture is retitled and its first line moves into the description; a short one is left alone', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      const titler = (request: ModelRequest): ScriptedTurn => {
        requests.push(request)
        return { text: ['"Rename the board header"'] }
      }
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [titler, titler], backlog: { titleRoutes: [{ model: 'scripted/default' }] } },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          assert.deepStrictEqual(yield* kernel.invoke(backlogTitling, {}), { configured: true })
          const [short] = yield* kernel.invoke(backlogCapture, { text: 'Dark board' })
          const [long] = yield* kernel.invoke(backlogCapture, { text: `${longFirstLine}\nseen on the web shell` })
          assert.isDefined(short)
          assert.isDefined(long)
          const retitled = yield* untilItem(long.id, item => item.title !== long.title)
          assert.strictEqual(retitled.title, 'Rename the board header')
          assert.strictEqual(retitled.body, `${longFirstLine}\n\nseen on the web shell`)
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: short.id })).item.title, 'Dark board')
          assert.lengthOf(requests, 1, 'only the capture worth a title asked the model')
          assert.include(requests[0]?.messages.at(-1)?.content ?? '', 'seen on the web shell')
        }),
      )
    }),
  )

  live('without a title route, a capture keeps its title, no model is asked, and suggesting a title says what to configure', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const requests: Array<ModelRequest> = []
      const titler = (request: ModelRequest): ScriptedTurn => {
        requests.push(request)
        return { text: ['A generated title'] }
      }
      yield* session(
        { home: dirs.home, workspace: dirs.workspace, turns: [titler] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const [long] = yield* kernel.invoke(backlogCapture, { text: `${longFirstLine}\nseen on the web shell` })
          assert.isDefined(long)
          const refused = yield* kernel.invoke(backlogSuggestTitle, { id: long.id }).pipe(Effect.flip)
          assert.include(refused.hint, 'Title routes')
          assert.strictEqual((yield* kernel.invoke(backlogGet, { id: long.id })).item.title, longFirstLine)
          assert.deepStrictEqual(yield* kernel.invoke(backlogTitling, {}), { configured: false })
          assert.lengthOf(requests, 0)
        }),
      )
    }),
  )
})
