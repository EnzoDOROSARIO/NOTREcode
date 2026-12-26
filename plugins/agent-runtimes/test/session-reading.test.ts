import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { KeeperClient, type Spooled } from '../src/keeper/client.ts'
import { encodeSpoolEntry, type SpoolEntry } from '../src/keeper/wire.ts'
import { SessionLines } from '../src/session-lines.ts'
import { SessionReadings } from '../src/session-reading.ts'

/**
 * A session's file read in pieces says what the same file says read whole: the captures are the recorded CLI's
 * (fixtures/claude-live), and the made ones hold what a border between two pieces can cut.
 */

const runId = 'a-session'
const mebibyte = 1024 * 1024

const spoolText = (entries: ReadonlyArray<SpoolEntry>) => entries.map(entry => `${encodeSpoolEntry(entry)}\n`).join('')
const linesOf = (texts: ReadonlyArray<string>) => texts.map((text, index) => ({ _tag: 'Line' as const, seq: index + 1, text }))

/** A home whose session `runId` left `text` as its spool. */
const homeWith = Effect.fnUntraced(function* (text: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'session-reading-' })
  const file = KeeperClient.spoolOf({ path, home, runId })
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFileString(file, text)

  return { home, file }
})

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ dir: Schema.String, data: Schema.Json })))
const captures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* path.fromFileUrl(new URL('./fixtures/claude-live/', import.meta.url))
  const names = (yield* fs.readDirectory(directory)).filter(name => name.endsWith('.ndjson'))

  return yield* Effect.forEach(names, name =>
    Effect.gen(function* () {
      const records = yield* Effect.forEach(
        (yield* fs.readFileString(path.join(directory, name))).split('\n').filter(line => line.trim() !== ''),
        line => decodeRecord(line),
      )

      return { name, texts: records.filter(record => record.dir === 'stdout').map(record => JSON.stringify(record.data)) }
    }),
  )
})

/** What a turn took from the whole file before it was read in pieces, each question with a pass of its own. */
const readWhole = (spool: Spooled, uuids: ReadonlyArray<string>, through: number | undefined) => {
  const prior = spool.lines.filter(line => line.seq <= (through ?? spool.lines.length))
  const first = prior.findIndex(line => SessionLines.uuidsNamed(line.text).some(uuid => uuids.includes(uuid)))
  const own = first < 0 ? [] : prior.slice(first)

  return {
    tasks: prior.flatMap(line => {
      const decoded = Option.getOrUndefined(SessionLines.decode(line.text))
      if (decoded === undefined) return []
      const ofTasks = decoded.type === 'system' && (decoded.task_id !== undefined || decoded.tasks !== undefined)
      return ofTasks || SessionLines.outputsNamed(decoded).length > 0 ? [{ seq: line.seq, line: decoded }] : []
    }),
    own,
    taken: new Set(own.flatMap(line => SessionLines.uuidsNamed(line.text))),
    acked: spool.acked,
  }
}

const withdrawnOf = Effect.fnUntraced(function* (texts: ReadonlyArray<string>) {
  const { home } = yield* homeWith(spoolText(linesOf(texts)))
  const withdrawals = SessionReadings.withdrawals()
  yield* SessionReadings.read({ home, runId, uuids: [], onLine: withdrawals.see })

  return yield* withdrawals.left({ home, runId })
})

describe('a session file read in pieces', () => {
  it.effect('says of every recorded session what the whole file said: a new turn, one of its own and a resumed one', () =>
    Effect.gen(function* () {
      const recorded = yield* captures
      assert.isAbove(recorded.length, 0)
      yield* Effect.forEach(recorded, ({ name, texts }) =>
        Effect.gen(function* () {
          const { home } = yield* homeWith(spoolText([...linesOf(texts), { _tag: 'Ack', seq: 2 }]))
          const spool = Option.getOrThrow(yield* KeeperClient.readSpool({ home, runId }))
          assert.deepStrictEqual(
            spool.lines.map(line => line.text),
            texts,
            name,
          )
          const named = [...new Set(texts.flatMap(SessionLines.uuidsNamed))]
          const asked = [['a-new-message'], [], ...named.map(uuid => [uuid])]
          yield* Effect.forEach(asked, uuids =>
            Effect.forEach([undefined, 0, Math.floor(texts.length / 2), texts.length], through =>
              Effect.gen(function* () {
                const reading = Option.getOrThrow(yield* SessionReadings.read({ home, runId, uuids, through }))
                assert.deepStrictEqual(reading, readWhole(spool, uuids, through), `${name}, ${uuids.join()} through ${String(through)}`)
              }),
            ),
          )
        }).pipe(Effect.scoped),
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a character and a line that a border cuts, and leaves out a half-written last line', () =>
    Effect.gen(function* () {
      // Three bytes each: 512 KiB is no multiple of three, so some border falls inside one. The second line spans pieces.
      const texts = ['€'.repeat(mebibyte / 3), '€'.repeat(mebibyte), 'the last whole line']
      const whole = spoolText([
        { _tag: 'Opened', token: 'printer' },
        ...linesOf(texts),
        { _tag: 'Ack', seq: 2 },
        { _tag: 'Exit', exitCode: 0, signal: null, stderr: ['a', 'b'] },
      ])
      const torn = encodeSpoolEntry({ _tag: 'Line', seq: 4, text: 'never finished' }).slice(0, -5)
      const { home } = yield* homeWith(`${whole}${torn}`)
      assert.deepStrictEqual(Option.getOrThrow(yield* KeeperClient.readSpool({ home, runId })), {
        lines: texts.map((text, index) => ({ seq: index + 1, text })),
        token: 'printer',
        acked: 2,
        exit: { exitCode: 0, signal: null, stderr: 'a\nb' },
      })
      assert.isTrue(Option.isNone(yield* KeeperClient.readSpool({ home, runId: 'no-such-session' })))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('takes each line once from a file that grows while it is read, one written in two halves included', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const texts = Array.from({ length: 40 }, (_, index) => `${String(index)} ${'x'.repeat(mebibyte / 20)}`)
      const { home, file } = yield* homeWith(spoolText(linesOf(texts)))
      const late = `${encodeSpoolEntry({ _tag: 'Line', seq: 41, text: 'printed meanwhile' })}\n`
      const halves = [late.slice(0, 20), late.slice(20)]
      const growing = FileSystem.FileSystem.of({
        ...fs,
        open: (name, options) =>
          Effect.map(fs.open(name, options), opened =>
            Object.create(opened, {
              readAlloc: {
                value: (size: number) =>
                  Effect.tap(opened.readAlloc(size), () => {
                    const half = halves.shift()
                    return half === undefined ? Effect.void : fs.writeFileString(file, half, { flag: 'a' })
                  }),
              },
            }),
          ),
      })
      const spool = yield* KeeperClient.readSpool({ home, runId }).pipe(Effect.provideService(FileSystem.FileSystem, growing))
      assert.deepStrictEqual(
        Option.getOrThrow(spool).lines.map(line => line.text),
        [...texts, 'printed meanwhile'],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live("lets the server's other work run in between", () =>
    Effect.gen(function* () {
      const texts = Array.from({ length: 64 }, () => 'x'.repeat(mebibyte / 16))
      const { home } = yield* homeWith(spoolText(linesOf(texts)))
      let turns = 0
      const seen = new Set<number>()
      yield* Effect.raceFirst(
        KeeperClient.scanSpool({ home, runId }, () => void seen.add(turns)),
        Effect.forever(
          Effect.andThen(
            Effect.sync(() => void (turns += 1)),
            Effect.yieldNow,
          ),
        ),
      )
      assert.isAtLeast(seen.size, 4, 'four mebibytes are not decoded in one go')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('takes one piece at a time when several turns start together', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home } = yield* homeWith(spoolText(linesOf(Array.from({ length: 32 }, () => 'x'.repeat(mebibyte / 16)))))
      let open = 0
      let most = 0
      const counting = FileSystem.FileSystem.of({
        ...fs,
        open: (name, options) =>
          Effect.map(fs.open(name, options), opened =>
            Object.create(opened, {
              readAlloc: {
                value: (size: number) =>
                  Effect.acquireUseRelease(
                    Effect.sync(() => void (most = Math.max(most, (open += 1)))),
                    () => opened.readAlloc(size),
                    () => Effect.sync(() => void (open -= 1)),
                  ),
              },
            }),
          ),
      })
      const read = KeeperClient.readSpool({ home, runId }).pipe(Effect.provideService(FileSystem.FileSystem, counting))
      const spools = yield* Effect.all([read, read, read, read], { concurrency: 'unbounded' })
      assert.deepStrictEqual(
        spools.map(spool => Option.getOrThrow(spool).lines.length),
        [32, 32, 32, 32],
      )
      assert.strictEqual(most, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('finds a message the CLI gave back and never got again', () =>
    Effect.gen(function* () {
      const texts = (yield* captures).find(capture => capture.name === 'interrupt-with-second-first.ndjson')?.texts ?? []
      const ack = texts.findIndex(text => text.includes('"cancelled":true'))
      assert.isAtLeast(ack, 0)
      const given = SessionLines.decode(texts[ack] ?? '').pipe(Option.map(SessionLines.givenBack), Option.getOrUndefined)
      assert.deepStrictEqual(yield* withdrawnOf(texts), [], 'the CLI got it again')
      assert.deepStrictEqual(yield* withdrawnOf(texts.slice(0, ack + 1)), [given], 'a server that ended here left it in no queue')
      const again = JSON.stringify({ type: 'user', uuid: SessionLines.takenNow(given ?? '') })
      assert.deepStrictEqual(yield* withdrawnOf([again, ...texts.slice(0, ack + 1)]), [], 'named on an earlier line')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
