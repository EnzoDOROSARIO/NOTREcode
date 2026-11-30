import { describe, expect, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem } from 'effect'
import { drain } from '../drain.ts'

type Command = readonly [string, ...string[]]

/** A land that fails for one named member and appends every argv it was handed, so the bisection order is visible. */
const landScript = `printf '%s\\n' "$*" >> land-log
for member in "$@"; do
  [ "$member" = two ] && exit 6
done
exit 0`

const echo = (text: string): Command => ['/bin/sh', '-c', `echo ${text}`]

const base = (cwd: string, queue: string) => ({
  cwd,
  queue,
  lock: `${cwd}/drain.lock`,
  batch: 6,
  dryRun: false,
  land: ['/bin/sh', '-c', landScript, 'drain'] satisfies Command,
  head: echo('abc1234') satisfies Command,
  conflicts: echo('kkmqzvpl') satisfies Command,
  pid: 1,
  token: 'test',
  isAlive: () => Effect.succeed(true),
})

describe('draining the landing queue', () => {
  it.effect('lands the stack once, bisects the red half and keeps only the member that did not land', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const queue = `${cwd}/queue.txt`
      yield* fs.writeFileString(queue, '# keep me\none tooling/x.test.ts\ntwo\nthree\n')

      const result = yield* drain(base(cwd, queue))

      expect(result.members).toEqual([
        { workspace: 'one', verdict: 'pushed', detail: 'abc1234' },
        { workspace: 'two', verdict: 'not_pushed', detail: 'gates' },
        { workspace: 'three', verdict: 'pushed', detail: 'abc1234' },
      ])
      expect(yield* fs.readFileString(`${cwd}/land-log`)).toBe('one two three\none\ntwo three\ntwo\nthree\n')
      expect(result.remaining).toEqual(['two'])
      expect(result.written).toBe(true)
      expect(yield* fs.readFileString(queue)).toBe('# keep me\ntwo\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('names the conflicting change ids and the member whose workspace is unknown', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const queue = `${cwd}/queue.txt`
      yield* fs.writeFileString(queue, 'conflicted\nunknown\n')
      const script = `for member in "$@"; do
  [ "$member" = conflicted ] && exit 2
  [ "$member" = unknown ] && exit 8
done
exit 0`
      const result = yield* drain({ ...base(cwd, queue), land: ['/bin/sh', '-c', script, 'drain'] })

      expect(result.members).toEqual([
        { workspace: 'conflicted', verdict: 'conflicts', detail: 'kkmqzvpl' },
        { workspace: 'unknown', verdict: 'no_workspace', detail: '' },
      ])
      expect(yield* fs.readFileString(queue)).toBe('conflicted\nunknown\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('--dry-run neither lands nor rewrites the queue', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const queue = `${cwd}/queue.txt`
      const text = 'one\ntwo\nthree\n'
      yield* fs.writeFileString(queue, text)

      const result = yield* drain({ ...base(cwd, queue), batch: 2, dryRun: true })

      expect(result.planned).toEqual(['one', 'two'])
      expect(result.members).toEqual([])
      expect(result.written).toBe(false)
      expect(yield* fs.exists(`${cwd}/land-log`)).toBe(false)
      expect(yield* fs.readFileString(queue)).toBe(text)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a queue line added while the stack is landing', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const queue = `${cwd}/queue.txt`
      yield* fs.writeFileString(queue, 'one\ntwo\n')
      // The land stands in for the minutes a real one takes: a `fleet queue add` lands in the same window.
      const script = `printf '%s\\n' late-ws >> "${queue}"\nexit 0`
      const result = yield* drain({ ...base(cwd, queue), land: ['/bin/sh', '-c', script, 'drain'] })

      expect(result.members.map(member => member.verdict)).toEqual(['pushed', 'pushed'])
      expect(result.remaining).toEqual(['late-ws'])
      expect(result.written).toBe(true)
      expect(yield* fs.readFileString(queue)).toBe('late-ws\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves an empty queue and an out-of-batch member alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const cwd = yield* fs.makeTempDirectoryScoped()
      const queue = `${cwd}/queue.txt`
      const empty = yield* drain(base(cwd, `${cwd}/missing.txt`))
      expect(empty.members).toEqual([])
      expect(empty.written).toBe(false)

      yield* fs.writeFileString(queue, 'one\ntwo\n')
      const batched = yield* drain({ ...base(cwd, queue), batch: 1, land: ['/bin/sh', '-c', 'exit 0', 'drain'] })
      expect(batched.members).toEqual([{ workspace: 'one', verdict: 'pushed', detail: 'abc1234' }])
      expect(batched.remaining).toEqual(['two'])
      expect(yield* fs.readFileString(queue)).toBe('two\n')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
