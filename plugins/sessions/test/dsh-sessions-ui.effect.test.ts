// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { dshSessionsComponent, RememberDshSessionsFolded } from '../src/ui/dsh-sessions.ts'

// Owner 2026-12-15: the thread list's DSH sessions group opened again on every reload.
describe('the DSH sessions group remembers its fold on this device', () => {
  it.effect('scene: a folded group stays folded after a reload', () =>
    Effect.gen(function* () {
      globalThis.localStorage.clear()
      const first = yield* HtmlScene.make(dshSessionsComponent, {})
      first.expect(Locator.attr('aria-expanded', 'true')).toExist()
      first.click(Locator.attr('id', 'dsh-sessions-head'))
      const folded = RememberDshSessionsFolded.make({ folded: true })
      first.expectExact(folded).resolve(RememberDshSessionsFolded, Component.noop)
      yield* folded.effect

      const reloaded = yield* HtmlScene.make(dshSessionsComponent, {})
      reloaded.expect(Locator.attr('aria-expanded', 'false')).toExist()
      globalThis.localStorage.clear()
    }).pipe(Effect.scoped),
  )
})
