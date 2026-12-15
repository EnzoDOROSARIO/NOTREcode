import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Scope } from 'effect'
import { makeLandingLedger } from '../src/landing-ledger.ts'
import { makeRefusedNotes, RefusedNote } from '../src/refused.ts'

/**
 * A refused line's note (F7): the verdict, the gate's log directory and the repro, in `landq/refused/<branch>.txt`, so
 * "is this line stuck?" is one file away instead of a ledger reading. Enqueuing the branch again or pushing it clears
 * the note; a refusal leaves one.
 */

const run = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const gateRecord = (branch: string, sha: string, run: string) =>
  JSON.stringify({ v: 1, at: '2026-12-14 07:26:25', lines: [branch], verdict: 'NOT_PUSHED', repro: { sha, run } })

const fixture = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-refused-' })
  const state = path.join(directory, 'state')
  yield* fs.makeDirectory(path.join(state, 'gate-logs', '20261214-072247-l-registries'), { recursive: true })
  yield* fs.writeFileString(
    path.join(directory, 'gates.jsonl'),
    `${gateRecord('l-other', 'aaaa1111', 'runs the other line')}\n${gateRecord('l-registries', '43328e0426cd', 'pnpm install --frozen-lockfile && pnpm exec vitest run tooling/composition/test/system-boots.test.ts')}\n`,
  )
  const notes = yield* makeRefusedNotes({ directory, state })
  const ledger = yield* makeLandingLedger({ directory })

  return { fs, path, directory, state, notes, ledger }
})

describe('refused notes', () => {
  it.effect('renders the verdict, the gate log and the repro a person needs to act', () =>
    run(
      Effect.sync(() => {
        const text = RefusedNote.render({
          branch: 'l-registries',
          at: '2026-12-14 07:22:49',
          verdict: 'NOT_PUSHED agent-imp-l-registries gate=tests reds=tests',
          gateDir: Option.some('/q/state/gate-logs/20261214-072247-l-registries'),
          repro: Option.some({ sha: '43328e0426cd', run: 'pnpm exec vitest run a.test.ts' }),
        })
        assert.include(text, 'l-registries refused 2026-12-14 07:22:49')
        assert.include(text, 'verdict: NOT_PUSHED agent-imp-l-registries gate=tests reds=tests')
        assert.include(text, 'gate log: /q/state/gate-logs/20261214-072247-l-registries')
        assert.include(text, 'repro: 43328e0426cd pnpm exec vitest run a.test.ts')
      }),
    ),
  )

  it.effect('takes the newest gate-log directory for the branch, and the record that names it', () =>
    run(
      Effect.sync(() => {
        const gateDir = RefusedNote.gateDir({
          state: '/q/state',
          branch: 'l-registries',
          names: ['20261214-060000-l-registries', '20261214-072247-l-registries', '20261214-072247-l-other'],
        })
        assert.deepStrictEqual(gateDir, Option.some('/q/state/gate-logs/20261214-072247-l-registries'))
        const records = [gateRecord('l-other', 'aaaa1111', 'other'), gateRecord('l-registries', '43328e0426cd', 'mine')].join('\n')
        assert.deepStrictEqual(RefusedNote.repro(records, 'l-registries'), Option.some({ sha: '43328e0426cd', run: 'mine' }))
        assert.deepStrictEqual(RefusedNote.repro(records, 'l-never-ran'), Option.none())
      }),
    ),
  )

  it.effect('writes the note with the branch repro and reads it back, then clears it', () =>
    run(
      Effect.gen(function* () {
        const { notes, directory, path } = yield* fixture()
        yield* notes.write({ branch: 'l-registries', verdict: 'NOT_PUSHED gate=tests', at: '2026-12-14 07:22:49' })
        const file = RefusedNote.file({ path, directory, branch: 'l-registries' })
        const text = yield* notes.of('l-registries')
        assert.isTrue(Option.isSome(text), 'no note was written')
        assert.include(Option.getOrThrow(text), '43328e0426cd')
        assert.deepStrictEqual(yield* notes.list, ['l-registries'])
        yield* notes.clear('l-registries')
        assert.deepStrictEqual(yield* notes.list, [])
        const fs = yield* FileSystem.FileSystem
        assert.isTrue(!(yield* fs.exists(file)), 'clear left the note behind')
      }),
    ),
  )

  it.effect('enqueuing the branch again clears its note', () =>
    run(
      Effect.gen(function* () {
        const { notes, ledger } = yield* fixture()
        yield* notes.write({ branch: 'l-registries', verdict: 'NOT_PUSHED gate=tests', at: '2026-12-14 07:22:49' })
        yield* ledger.append(9, 'l-registries', 'refused', 'NOT_PUSHED gate=tests')
        assert.deepStrictEqual(yield* notes.list, ['l-registries'], 'the ledger append did not leave the note alone')
        yield* ledger.enqueue('l-registries', 'helper')
        assert.deepStrictEqual(yield* notes.list, [])
      }),
    ),
  )

  it.effect('a pushed ledger row clears the note too', () =>
    run(
      Effect.gen(function* () {
        const { notes, ledger } = yield* fixture()
        yield* notes.write({ branch: 'l-registries', verdict: 'NOT_PUSHED gate=tests', at: '2026-12-14 07:22:49' })
        yield* ledger.append(9, 'l-registries', 'pushed', 'gate 2m30s')
        assert.deepStrictEqual(yield* notes.list, [])
      }),
    ),
  )
})
