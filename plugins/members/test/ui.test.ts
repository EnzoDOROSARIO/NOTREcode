import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@maocode/kernel'
import { uiContributions, uiModule } from '@maocode/docklayout/contracts'
import { layoutPlugin } from '@maocode/docklayout/plugin'
import { threadsPlugin } from '@maocode/threads'
import { Effect, Path } from 'effect'
import { makeMembersPlugin } from '../src/plugin.ts'
import { database } from './harness.ts'

describe('members settings section', () => {
  it.effect('is contributed to settings.sections as a sandboxed frame the layout serves from the plugin folder', () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const kernel = yield* makeKernel([threadsPlugin, layoutPlugin({ uiRoots: { members: path.resolve(import.meta.dirname, '..') } }), makeMembersPlugin()])
      const entries = yield* kernel.invoke(uiContributions, { slot: 'settings.sections' })
      assert.deepInclude(entries, {
        _tag: 'SlotItem',
        plugin: 'members',
        slot: 'settings.sections',
        id: 'members.settings',
        title: 'Members',
        icon: 'users',
        source: { _tag: 'Frame', path: 'ui/settings.html' },
      })
      const page = yield* kernel.invoke(uiModule, { plugin: 'members', path: 'ui/settings.html' })
      assert.strictEqual(page.contentType, 'text/html')
      assert.include(page.source, "type: 'mao.invoke'", 'the frame reaches the kernel only through the page bridge')
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )
})
