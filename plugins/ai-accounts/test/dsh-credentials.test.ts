import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, layer } from '@effect/vitest'
import { Effect, FileSystem, Option, Redacted } from 'effect'
import { dshCredentialsBackend } from '../src/dsh-credentials.ts'

/** Stand-ins for what DSH keeps: a key under `refs`, and OAuth state under `records` that must never be read. */
const key = 'sk-dsh-ref-never-printed-71c2'
const oauth = 'gho-records-never-read-9f30'

describe('the DSH credentials backend', () =>
  layer(NodeServices.layer)(it => {
    it.effect('answers a secret:NAME from DSH refs only, as a Redacted value, and lists only those names', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-credentials-' })
        const file = `${root}/.credentials.yaml`
        yield* fs.writeFileString(
          file,
          `version: 1\nrecords:\n  copilot:\n    kind: oauth\n    payload:\n      access: ${oauth}\nrefs:\n  OPENCODE_GO_MATHIAS_API_KEY: ${key}\n  EMPTY_ONE: ""\n`,
        )
        const backend = dshCredentialsBackend({ file, fs })
        assert.strictEqual((yield* backend.probe).state, 'ready')
        const found = yield* backend.get('OPENCODE_GO_MATHIAS_API_KEY')
        assert.strictEqual(Option.map(found, Redacted.value).pipe(Option.getOrNull), key)
        assert.notInclude(String(Option.getOrNull(found)), key)
        assert.isTrue(Option.isNone(yield* backend.get('copilot')))
        assert.isTrue(Option.isNone(yield* backend.get('EMPTY_ONE')))
        assert.deepStrictEqual(yield* backend.names, ['OPENCODE_GO_MATHIAS_API_KEY'])
        assert.isUndefined(backend.set)
        assert.isUndefined(backend.remove)
      }),
    )

    it.effect('no DSH file is an empty store, reported missing; a file that is not DSH credentials fails with a next step', () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-dsh-credentials-' })
        const absent = dshCredentialsBackend({ file: `${root}/.credentials.yaml`, fs })
        assert.strictEqual((yield* absent.probe).state, 'missing')
        assert.deepStrictEqual(yield* absent.names, [])
        yield* fs.writeFileString(`${root}/broken.yaml`, 'refs: [not, a, map]\n')
        const broken = yield* Effect.flip(dshCredentialsBackend({ file: `${root}/broken.yaml`, fs }).names)
        assert.strictEqual(broken._tag, 'SecretBackendFailure')
        assert.include(broken.hint, 'mao secrets set')
      }),
    )
  }))
