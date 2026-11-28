import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import {
  decodeUiCommandRecord,
  decodeUiSnapshot,
  defineUiCommand,
  UiCommandDefinitionError,
  UiCommandRecord,
  UiSnapshot,
  uiSnapshotFindings,
} from '../src/index.ts'

/**
 * The contracts themselves: what a snapshot may carry, how a command definition is validated, what a log record is. The
 * kit proves a controller honors them; these prove the shapes refuse what they must before any controller runs.
 */

const frame: typeof UiSnapshot.Type = {
  revision: 3,
  surface: 'tui',
  place: { _tag: 'tui', screen: 'threads' },
  overlays: [{ id: 'palette', kind: 'palette' }],
  focus: 'threads.demo',
  items: [{ id: 'threads.demo', list: 'threads', selected: true }],
  composerLength: 12,
  islands: {},
}

describe('the snapshot contract', () => {
  it.effect('decodes a frame and keeps the composer to its length', () =>
    Effect.gen(function* () {
      const decoded = yield* decodeUiSnapshot(frame)
      assert.deepStrictEqual(decoded, frame)
    }),
  )

  it.effect('refuses a frame that carries what a user typed', () =>
    Effect.gen(function* () {
      const exit = yield* decodeUiSnapshot({ ...frame, composerText: 'the secret I typed' }).pipe(Effect.exit)
      assert.isTrue(exit._tag === 'Failure', 'a snapshot holding composer text must not decode')
    }),
  )

  it.effect('names every invariant the Schema cannot state', () =>
    Effect.sync(() => {
      const broken: typeof UiSnapshot.Type = {
        ...frame,
        place: { _tag: 'web', url: 'http://localhost/', route: 'home' },
        overlays: [
          { id: 'palette', kind: 'palette' },
          { id: 'palette', kind: 'dialog' },
        ],
        items: [
          { id: 'threads.demo', list: 'threads' },
          { id: 'threads.demo', list: 'threads' },
        ],
        islands: { '': { open: true } },
      }
      const findings = uiSnapshotFindings(broken)
      assert.strictEqual(findings.length, 4, findings.join('; '))
    }),
  )
})

describe('the command definition', () => {
  it.effect('refuses an id that is not area.verb, no affected path, and a path that is not a state path', () =>
    Effect.sync(() => {
      assert.throws(
        () => defineUiCommand({ id: 'Submit', label: 'Submit', input: Schema.Struct({}), authority: 'any', affects: ['composer'] }),
        UiCommandDefinitionError,
      )
      assert.throws(
        () => defineUiCommand({ id: 'composer.submit', label: 'Submit', input: Schema.Struct({}), authority: 'any', affects: [] }),
        UiCommandDefinitionError,
      )
      assert.throws(
        () => defineUiCommand({ id: 'composer.submit', label: 'Submit', input: Schema.Struct({}), authority: 'any', affects: ['Composer length'] }),
        UiCommandDefinitionError,
      )
    }),
  )
})

describe('the replay record', () => {
  it.effect('decodes a record and refuses one carrying a field the contract does not name', () =>
    Effect.gen(function* () {
      const record: typeof UiCommandRecord.Type = {
        seq: 0,
        id: 'thread.open',
        caller: { _tag: 'agent', name: 'mcp' },
        input: { thread: 'threads.demo' },
        outcome: 'applied',
        revisionBefore: 0,
        revisionAfter: 1,
      }
      assert.deepStrictEqual(yield* decodeUiCommandRecord(record), record)
      const exit = yield* decodeUiCommandRecord({ ...record, composerText: 'typed' }).pipe(Effect.exit)
      assert.isTrue(exit._tag === 'Failure', 'a record holding composer text must not decode')
    }),
  )

  it.effect('decodes both outcomes, and keeps the refusal code on a refused call', () =>
    Effect.gen(function* () {
      const refused = yield* decodeUiCommandRecord({
        seq: 1,
        id: 'review.accept',
        caller: { _tag: 'agent', name: 'webmcp' },
        input: null,
        outcome: 'refused',
        refused: 'authority',
        revisionBefore: 1,
        revisionAfter: 1,
      })
      assert.strictEqual(refused.refused, 'authority')
      assert.strictEqual(refused.outcome, 'refused')
    }),
  )
})
