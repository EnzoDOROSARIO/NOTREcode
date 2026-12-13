import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { ExternalProtocol } from '../src/protocol.ts'
import { fakeProtocol, fakeProtocolCli, protocolCases } from '../src/testing.ts'

/**
 * A protocol someone outside this repository wrote: the fixture CLI's binary, the fake line format. Nothing here ships
 * it, which is the point — a provider substitutes its own object and the same cases have to hold.
 */
const fixtureProtocol: ExternalProtocol = { ...fakeProtocol, id: 'fixture-cli', binary: 'fake-protocol-cli.mjs' }

/** The shape a case for an id nothing registered has to report: the error by its tag, and the id it refused. */
const refusal = Schema.Struct({
  refused: Schema.Struct({ protocol: Schema.String, tag: Schema.Literal('UnknownProtocol') }),
})

/** What each line the fixture writes decodes into, as tags: the fixture and the port share one line format. */
const tagsOf = (protocol: ExternalProtocol, line: string) => Option.map(protocol.parseLine(line), events => events.map(event => event._tag))

describe('a third-party protocol substitutes through protocolCases', () => {
  it('obeys every case, on the fixture CLI this repository does not ship', () => {
    for (const protocolCase of protocolCases) {
      const { ok, observed } = protocolCase.verify(fixtureProtocol)
      assert.isTrue(ok, `${fixtureProtocol.id}: ${protocolCase.name}: ${JSON.stringify(observed)}`)
    }
  })

  it('is refused by name on an id nothing registered, so a boot can name the ids it did load', () => {
    const refusals = protocolCases.flatMap(protocolCase =>
      Option.match(Schema.decodeUnknownOption(refusal)(protocolCase.verify(fixtureProtocol).observed), {
        onNone: () => [],
        onSome: ({ refused }) => [{ name: protocolCase.name, refused }],
      }),
    )
    assert.lengthOf(refusals, 1, 'no protocol case reports an unknown id refused by name')
    assert.deepStrictEqual(refusals[0]?.refused, { protocol: 'not-a-protocol', tag: 'UnknownProtocol' })
  })

  it.effect('stands on an executable that speaks the lines the port decodes', () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const executable = yield* path.fromFileUrl(fakeProtocolCli)
      const info = yield* fileSystem.stat(executable)
      assert.strictEqual(info.type, 'File')
      assert.isTrue((info.mode & 0o100) !== 0, `${executable} is not executable, so nothing can spawn it`)
      const source = yield* fileSystem.readFileString(executable)
      assert.strictEqual(source.split('\n')[0], '#!/usr/bin/env node')
      // The lines the fixture writes are the ones the protocol decodes: one format, checked without spawning.
      assert.deepStrictEqual(tagsOf(fixtureProtocol, '{"session":"sess-1"}'), Option.some(['Session']))
      assert.deepStrictEqual(tagsOf(fixtureProtocol, '{"session":"sess-1","text":"hi"}'), Option.some(['Session', 'Text']))
      assert.isTrue(Option.isNone(tagsOf(fixtureProtocol, 'fake-cli heard: hi')))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
