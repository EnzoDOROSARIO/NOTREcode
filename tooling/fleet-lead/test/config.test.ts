import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Cause, Effect, Exit, FileSystem, Option, Path } from 'effect'
import { FleetConfig } from '../config.ts'

const readExample = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return yield* fs.readFileString(path.join(import.meta.dirname, '..', 'fleet.example.json'))
}).pipe(Effect.provide(NodeServices.layer))

const failureMessage = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return ''
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause))
  return error instanceof Error ? error.message : String(error)
}

const configWith = (hosts: ReadonlyArray<unknown>) =>
  JSON.stringify({
    hosts,
    gates: ['node --run typecheck'],
  })

const baseHost = {
  name: 'alpha',
  transport: 'local',
  repo: '~/dev/example',
  worktrees: '~/dev/example-threads',
  logs: '~/.local/state/fleet/alpha',
  sessions: 4,
}

describe('the fleet config the owner writes', () => {
  it.effect('decodes the shipped example, which names no real machine or path', () =>
    Effect.gen(function* () {
      const fleet = yield* FleetConfig.decode(yield* readExample)
      assert.equal(fleet.hosts.length, 3)
      assert.equal(FleetConfig.totalSessions(fleet), 12)
      assert.deepEqual(fleet.relaySkip, ['feat/', '_lander'])
      const text = yield* readExample
      assert.notInclude(text, '/Users/')
      assert.notInclude(text, '/home/')
    }),
  )

  it.effect('keeps the fields a host needs to be dispatched to', () =>
    Effect.gen(function* () {
      const fleet = yield* FleetConfig.decode(yield* readExample)
      const beta = FleetConfig.findHost(fleet, 'beta')
      assert.isDefined(beta)
      if (beta === undefined) return
      assert.equal(beta.transport, 'ssh')
      assert.equal(beta.target, 'user@beta')
      assert.include(FleetConfig.describeHost(beta), 'ssh user@beta')
      assert.include(FleetConfig.describeHost(beta), '4 sessions')
    }),
  )

  it.effect('refuses two hosts with the same name', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(configWith([baseHost, { ...baseHost, sessions: 2 }])))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'appears twice')
    }),
  )

  it.effect('refuses a name that cannot also be a directory or a session name', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(configWith([{ ...baseHost, name: 'Alpha Mac' }])))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'not a lowercase token')
    }),
  )

  it.effect('refuses a host that allows no sessions', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(configWith([{ ...baseHost, sessions: 0 }])))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'allows 0 sessions')
    }),
  )

  it.effect('refuses a remote host without a target', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(configWith([{ ...baseHost, transport: 'ssh' }])))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'names no ssh target')
    }),
  )

  it.effect('refuses a fleet with no gates, because nothing would be proved before a push', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(JSON.stringify({ hosts: [baseHost] })))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'runs no gates')
    }),
  )

  it.effect('refuses an unknown field instead of silently ignoring a typo', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(FleetConfig.decode(configWith([{ ...baseHost, session: 4 }])))
      assert.isTrue(Exit.isFailure(exit))
      assert.include(failureMessage(exit), 'does not match its schema')
    }),
  )
})
