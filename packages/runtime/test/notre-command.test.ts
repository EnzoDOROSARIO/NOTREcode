import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { notreCommandFor } from '../src/index.ts'
import { environment } from './harness.ts'

/** The `notre` a hint prints (the waiting sign-in page, the serve log, the inbox) reaches the installation that printed it. */
describe('notreCommandFor', () => {
  it.effect('the default home needs no NOTRECODE_HOME', () =>
    notreCommandFor({ home: '/home/ada/.notrecode' }).pipe(
      Effect.map(command => assert.strictEqual(command, 'notre')),
      Effect.provide(environment({ HOME: '/home/ada' })),
    ),
  )

  it.effect('another home is named, quoted for the shell when it has to be', () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* notreCommandFor({ home: '/srv/notrecode' }), 'NOTRECODE_HOME=/srv/notrecode notre')
      assert.strictEqual(yield* notreCommandFor({ home: "/srv/ada's home" }), `NOTRECODE_HOME='/srv/ada'\\''s home' notre`)
    }).pipe(Effect.provide(environment({ HOME: '/home/ada' }))),
  )

  it.effect('without HOME, no home counts as the default', () =>
    notreCommandFor({ home: '/home/ada/.notrecode' }).pipe(
      Effect.map(command => assert.strictEqual(command, 'NOTRECODE_HOME=/home/ada/.notrecode notre')),
      Effect.provide(environment({})),
    ),
  )
})
