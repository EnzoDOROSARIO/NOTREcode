// @vitest-environment happy-dom
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { Load, Message, ProjectScriptsMenuNoDeps, Run, Stop } from '../src/ui/scripts-menu.ts'

/** The thread header's ▶ menu (additions A4): the project's scripts, a running one offered as Stop, nothing without one. */

const scripts = [
  { id: 'dev', name: 'Dev server', process: 'script:dev', previewUrl: 'localhost:5173' },
  { id: 'test', name: 'Tests', process: 'script:test' },
]

describe('the ▶ menu of project scripts', () => {
  it.effect('draws nothing while the project declares no script', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectScriptsMenuNoDeps, {})
      s.resolve(Load, Message.Loaded({ scripts: [], running: [] }))
      s.expect(Locator.attr('data-project-scripts', 'none')).toExist()
      s.expect(Locator.attr('id', 'project-scripts-trigger')).toBeAbsent()
    }),
  )

  it.effect('runs a script in the thread, then opens its preview address', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectScriptsMenuNoDeps, {})
      s.resolve(Load, Message.Loaded({ scripts, running: [] }))
        .expect(Locator.attr('data-script-row', 'dev'))
        .toHaveText('Dev server')
        .childEmit(Menu, 'project-scripts-menu', MenuEvents.Picked({ value: 'run:dev' }))
        .expectExact(Run.make({ id: 'dev' }))
        .resolve(Run, Message.Ran({ previewUrl: 'localhost:5173' }))
        .emitted(IslandEvents.RunCommand({ command: 'processes.preview.open', input: { url: 'localhost:5173' } }))
        .resolve(Load, Message.Loaded({ scripts, running: ['script:dev'] }))
        .expect(Locator.attr('id', 'project-scripts-trigger'))
        .toHaveAttribute('data-running', '1')
    }),
  )

  it.effect('offers a running script as Stop, marked', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectScriptsMenuNoDeps, {})
      s.resolve(Load, Message.Loaded({ scripts, running: ['script:dev'] }))
        .expect(Locator.attr('data-script-row', 'dev'))
        .toHaveText('Stop Dev server')
        .childEmit(Menu, 'project-scripts-menu', MenuEvents.Picked({ value: 'stop:dev' }))
        .expectExact(Stop.make({ id: 'dev' }))
        .resolve(Stop, Message.Stopped())
        .resolve(Load, Message.Loaded({ scripts, running: [] }))
    }),
  )
})
