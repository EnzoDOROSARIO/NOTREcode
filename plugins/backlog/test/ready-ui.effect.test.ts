import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { uiContributions } from '@maocode/docklayout/contracts'
import { Kernel } from '@maocode/kernel'
import { Effect, Schema, type Scope } from 'effect'
import { scratch, session } from './harness.ts'

/**
 * The Ready work panel (`ui-metadata.ts`, features.json `ready-panel`): what an agent can start now, and why every other
 * item waits. It replaces `ui/ready.html` + `ui/ready.js`, a sandboxed frame that talked `postMessage` `mao.invoke` over
 * `backlog.ready`; the behaviours below are that frame's, one assertion each, plus the one the port adds:
 *
 * 1. One read of `backlog.ready` with no arguments when the panel starts, and no poll: nothing asks again by itself.
 * 2. A row names its item as `b:<id>`, its column and its priority on the header line, its title under it, and the why.
 * 3. Ready reads `ready`; `BlockedBy` reads `blocked by b:<item> (<status>)`; `OpenChildren` reads `<n> open child` /
 *    `<n> open children`; `Claimed` reads `claimed by <holder.id>`; `InProgress` reads `in progress (<status>)`; `Closed`
 *    reads its status. Several reasons join with ` · `, in the order the operation answered them.
 * 4. A read that answered nothing ready says `Nothing ready.`, and no item is drawn as a row of its own.
 * 5. A read that failed says why and never claims there is nothing ready: it is the panel's retry.
 * 6. A row opens its item: the reasons one per line, and the items it waits on and its children by id.
 * 7. Two panels are two views: opening a row in one leaves the other as it was.
 *
 * The declaration test runs a real kernel, because a panel kind nobody lists draws nothing.
 */

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)), 20_000) // boots the local runtime

describe('Ready work panel', () => {
  live('the backlog plugin contributes one panel kind, drawn by its own Effect UI island', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        { home: dirs.home, workspace: dirs.workspace },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const PanelKind = Schema.Struct({
            _tag: Schema.Literal('PanelKind'),
            plugin: Schema.String,
            id: Schema.String,
            title: Schema.String,
            multiple: Schema.optionalKey(Schema.Boolean),
            source: Schema.Struct({ _tag: Schema.String, module: Schema.optionalKey(Schema.String), path: Schema.optionalKey(Schema.String) }),
          })
          const panels = (yield* kernel.invoke(uiContributions, {})).flatMap(raw => {
            const decoded = Schema.decodeUnknownOption(PanelKind)(raw)
            return decoded._tag === 'Some' && decoded.value.plugin === 'backlog' ? [decoded.value] : []
          })
          assert.deepStrictEqual(
            panels.map(panel => [panel.id, panel.title, panel.multiple ?? true, panel.source._tag, panel.source.module ?? panel.source.path]),
            // One Ready work panel: a second one would answer the same question with the same read.
            [['backlog.ready', 'Ready work', false, 'Island', '@maocode/backlog/ui/ready']],
          )
        }),
      )
    }),
  )
})
